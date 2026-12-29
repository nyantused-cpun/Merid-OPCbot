/**
 * Safe, zero-dependency, whitelisted China e-Invoice (数电票) XML parser & controlled importer.
 *
 * Security invariants:
 *   1. Tools ONLY accept a controlled `importId` registered in `controlled_imports` (NEVER arbitrary file_path/repo_path!).
 *   2. Hard limits on byte size, nesting depth, and node count.
 *   3. Hard rejection of <!DOCTYPE, <!ENTITY, SYSTEM, PUBLIC, external URLs, and arbitrary processing instructions (no XXE, no network fetches).
 *   4. Invoice number preserved as string (leading zeros & 20-digit 数电票 IDs intact).
 *   5. Line-level ex-tax, tax, inc-tax, rate, and exemption semantics preserved (no single invoice-level rate overwrite).
 *   6. Dedup by (doc_type, 'cn_einvoice_no', invoice_no); same invoice + different content -> exception queue (manual review).
 *   7. Verification & usage confirmation default to 'unverified' / 'not_confirmed' — never fabricates official status.
 */

import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { BookHandle } from './db.js';
import {
  ensurePrivateDir,
  ensurePrivateFile,
  resolveSafeSubpath,
  sha256Buffer,
  withWriteTransaction,
} from './db.js';
import {
  computeTaxFromExTax,
  formatCentsToYuan,
  parseRateDecimalToBps,
  parseYuanToCents,
} from './money.js';
import { writeAuditLog } from './ledger.js';

export const SUPPORTED_EINVOICE_XML_SPEC = 'CN-EINV-XML-V1';
export const COMPAT_EINVOICE_XML_SPEC = 'CN-EINV-XML-COMPAT';
export const MAX_XML_BYTES = 512 * 1024; // 512 KB
export const MAX_XML_DEPTH = 12;
export const MAX_XML_NODES = 2000;

export class XmlSecurityError extends Error {
  readonly code = 'XML_SECURITY_REJECTED';
  constructor(message: string) {
    super(message);
    this.name = 'XmlSecurityError';
  }
}

export class ControlledImportError extends Error {
  readonly code = 'CONTROLLED_IMPORT_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ControlledImportError';
  }
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

const SAFE_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeSafeEntities(raw: string): string {
  return raw.replace(/&([a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, (_match, ent: string) => {
    if (ent in SAFE_ENTITIES) return SAFE_ENTITIES[ent]!;
    if (ent.startsWith('#x')) {
      const cp = Number.parseInt(ent.slice(2), 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) {
        throw new XmlSecurityError(`invalid hex character reference: &${ent};`);
      }
      return String.fromCodePoint(cp);
    }
    if (ent.startsWith('#')) {
      const cp = Number.parseInt(ent.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) {
        throw new XmlSecurityError(`invalid decimal character reference: &${ent};`);
      }
      return String.fromCodePoint(cp);
    }
    throw new XmlSecurityError(`unsupported or forbidden XML entity reference: &${ent};`);
  });
}

/**
 * Minimal strict safe XML DOM parser.
 * Rejects DTD, DOCTYPE, ENTITY, external references, deep nesting, oversized input, and malformed tags.
 */
export function parseSafeXml(xmlText: string): XmlNode {
  const bytes = Buffer.byteLength(xmlText, 'utf8');
  if (bytes === 0) throw new XmlSecurityError('XML payload is empty');
  if (bytes > MAX_XML_BYTES) {
    throw new XmlSecurityError(`XML payload exceeds max size (${bytes} > ${MAX_XML_BYTES} bytes)`);
  }

  // Hard security scan before parsing
  if (/<!\s*(DOCTYPE|ENTITY|NOTATION|ELEMENT|ATTLIST)\b/i.test(xmlText)) {
    throw new XmlSecurityError('DTD / DOCTYPE / ENTITY declarations are strictly forbidden (XXE protection)');
  }
  if (/<!\[INCLUDE\b|<!\[IGNORE\b/i.test(xmlText)) {
    throw new XmlSecurityError('XML conditional sections are forbidden');
  }
  if (/\b(?:SYSTEM|PUBLIC)\s+["']/i.test(xmlText)) {
    throw new XmlSecurityError('external SYSTEM/PUBLIC references are forbidden');
  }

  let pos = 0;
  const len = xmlText.length;
  // Strip UTF-8 BOM
  if (xmlText.charCodeAt(0) === 0xfeff) pos = 1;

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let nodeCount = 0;

  while (pos < len) {
    const lt = xmlText.indexOf('<', pos);
    if (lt === -1) {
      const tail = xmlText.slice(pos).trim();
      if (tail.length > 0 && stack.length === 0) {
        throw new XmlSecurityError('unexpected text outside root element');
      }
      break;
    }

    if (lt > pos) {
      const textChunk = xmlText.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += decodeSafeEntities(textChunk);
      } else if (textChunk.trim().length > 0) {
        throw new XmlSecurityError('unexpected text before root element');
      }
    }

    // Comment
    if (xmlText.startsWith('<!--', lt)) {
      const end = xmlText.indexOf('-->', lt + 4);
      if (end === -1) throw new XmlSecurityError('unterminated XML comment');
      pos = end + 3;
      continue;
    }

    // CDATA
    if (xmlText.startsWith('<![CDATA[', lt)) {
      const end = xmlText.indexOf(']]>', lt + 9);
      if (end === -1) throw new XmlSecurityError('unterminated CDATA section');
      if (stack.length === 0) throw new XmlSecurityError('CDATA outside root element');
      stack[stack.length - 1]!.text += xmlText.slice(lt + 9, end);
      pos = end + 3;
      continue;
    }

    // Processing instruction: only allow <?xml ...?> declaration
    if (xmlText.startsWith('<?', lt)) {
      const end = xmlText.indexOf('?>', lt + 2);
      if (end === -1) throw new XmlSecurityError('unterminated processing instruction');
      const pi = xmlText.slice(lt + 2, end).trim();
      if (!/^xml(\s|$)/i.test(pi) || root !== null || stack.length > 0) {
        throw new XmlSecurityError(`forbidden processing instruction: <?${pi.slice(0, 32)}?>`);
      }
      pos = end + 2;
      continue;
    }

    // Reject any other <! construct
    if (xmlText.startsWith('<!', lt)) {
      throw new XmlSecurityError('forbidden XML markup declaration');
    }

    // Closing tag
    if (xmlText.startsWith('</', lt)) {
      const gt = xmlText.indexOf('>', lt + 2);
      if (gt === -1) throw new XmlSecurityError('unterminated closing tag');
      const tagName = xmlText.slice(lt + 2, gt).trim();
      const top = stack.pop();
      if (!top || top.tag !== tagName) {
        throw new XmlSecurityError(`mismatched closing tag </${tagName}> (expected </${top?.tag ?? 'EOF'}>)`);
      }
      top.text = top.text.trim();
      pos = gt + 1;
      continue;
    }

    // Opening or self-closing tag
    const gt = xmlText.indexOf('>', lt + 1);
    if (gt === -1) throw new XmlSecurityError('unterminated opening tag');
    let rawHeader = xmlText.slice(lt + 1, gt);
    const selfClosing = rawHeader.endsWith('/');
    if (selfClosing) rawHeader = rawHeader.slice(0, -1);
    rawHeader = rawHeader.trim();

    const tagMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(rawHeader);
    if (!tagMatch) throw new XmlSecurityError(`invalid XML tag name: <${rawHeader.slice(0, 24)}>`);
    const tag = tagMatch[1]!;

    const attrStr = rawHeader.slice(tag.length);
    const attrs: Record<string, string> = {};
    const attrRe = /\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrStr)) !== null) {
      const k = m[1]!;
      if (k in attrs) throw new XmlSecurityError(`duplicate attribute ${k} on <${tag}>`);
      attrs[k] = decodeSafeEntities(m[2] ?? m[3] ?? '');
    }

    nodeCount += 1;
    if (nodeCount > MAX_XML_NODES) {
      throw new XmlSecurityError(`XML node count exceeds limit (${MAX_XML_NODES})`);
    }
    if (stack.length + 1 > MAX_XML_DEPTH) {
      throw new XmlSecurityError(`XML nesting depth exceeds limit (${MAX_XML_DEPTH})`);
    }

    const node: XmlNode = { tag, attrs, text: '', children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
    } else {
      if (root !== null) throw new XmlSecurityError('multiple root XML elements are forbidden');
      root = node;
    }

    if (!selfClosing) {
      stack.push(node);
    }
    pos = gt + 1;
  }

  if (stack.length > 0) {
    throw new XmlSecurityError(`unclosed XML tag <${stack[stack.length - 1]!.tag}>`);
  }
  if (!root) throw new XmlSecurityError('no root XML element found');
  return root;
}

function getUniqueChild(node: XmlNode, tag: string): XmlNode | undefined {
  const matches = node.children.filter((c) => c.tag === tag);
  if (matches.length > 1) {
    throw new XmlSecurityError(`duplicate critical element <${tag}> under <${node.tag}>`);
  }
  return matches[0];
}

function requireChildText(node: XmlNode, tag: string): string {
  const child = getUniqueChild(node, tag);
  if (!child || !child.text.trim()) {
    throw new XmlSecurityError(`missing required element <${tag}> under <${node.tag}>`);
  }
  return child.text.trim();
}

export interface ParsedEInvoiceLine {
  lineNo: number;
  itemName: string;
  taxClassCode: string | null;
  amountExTaxCents: bigint;
  taxCents: bigint;
  amountIncTaxCents: bigint;
  taxRateBps: bigint | null;
  taxTreatment: 'taxable' | 'exempt' | 'zero_rate' | 'non_taxable' | 'manual_review';
}

export interface ParsedEInvoice {
  specVersion: string;
  invoiceNo: string; // STRICT string!
  docType: 'einvoice_out' | 'einvoice_in' | 'einvoice_red';
  invoiceKind: 'normal' | 'special' | 'red_normal' | 'red_special';
  relatedBlueInvoiceNo: string | null;
  issueDate: string;
  currency: string;
  sellerName: string;
  sellerTaxId: string;
  buyerName: string;
  buyerTaxId: string;
  totalExTaxCents: bigint;
  totalTaxCents: bigint;
  totalIncTaxCents: bigint;
  lines: ParsedEInvoiceLine[];
}

function localTagName(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function findFirstChild(node: XmlNode, aliases: readonly string[]): XmlNode | undefined {
  const lower = new Set(aliases.map((a) => a.toLowerCase()));
  return node.children.find((c) => lower.has(localTagName(c.tag).toLowerCase()));
}

function findChildText(node: XmlNode, aliases: readonly string[]): string | undefined {
  const found = findFirstChild(node, aliases);
  const txt = found?.text.trim();
  return txt && txt.length > 0 ? txt : undefined;
}

function normalizeDateString(raw: string): string {
  const t = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  if (/^\d{8}/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  const cn = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(t);
  if (cn) return `${cn[1]}-${cn[2]!.padStart(2, '0')}-${cn[3]!.padStart(2, '0')}`;
  return t;
}

function normalizeRateString(raw: string): string {
  const t = raw.trim();
  if (t.endsWith('%')) {
    const num = Number.parseFloat(t.slice(0, -1));
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      return (num / 100).toFixed(4).replace(/\.?0+$/, '') || '0';
    }
  }
  return t;
}

function parseCompatEInvoiceXml(root: XmlNode): ParsedEInvoice {
  const eiInfo =
    findFirstChild(root, ['EInvoiceData', 'Header', 'Fpxx', 'EI', 'InvoiceHeader']) ?? root;
  // Support BOTH nested (<Header><BasicInformation>...) AND sibling (<Header/> <BasicInformation/>) hierarchies!
  const basicInfo =
    findFirstChild(eiInfo, ['BasicInformation', 'TaxSupervisionInfo', 'BasicInfo']) ??
    findFirstChild(root, ['BasicInformation', 'TaxSupervisionInfo', 'BasicInfo']) ??
    eiInfo;
  const sellerInfo =
    findFirstChild(eiInfo, ['SellerInformation', 'Seller', 'Xsf', 'SellerInfo']) ??
    findFirstChild(root, ['SellerInformation', 'Seller', 'Xsf', 'SellerInfo']);
  const buyerInfo =
    findFirstChild(eiInfo, ['BuyerInformation', 'Buyer', 'Gmf', 'BuyerInfo']) ??
    findFirstChild(root, ['BuyerInformation', 'Buyer', 'Gmf', 'BuyerInfo']);
  const superInfo =
    findFirstChild(eiInfo, ['TaxSupervisionInfo']) ??
    findFirstChild(root, ['TaxSupervisionInfo']);

  const searchNodes = [basicInfo, superInfo, eiInfo, root].filter((n): n is XmlNode => Boolean(n));
  const findAny = (aliases: readonly string[]) => {
    for (const n of searchNodes) {
      const v = findChildText(n, aliases);
      if (v !== undefined) return v;
    }
    return undefined;
  };

  const invoiceNo = findAny(['EIid', 'InvoiceNumber', 'InvoiceNo', 'Fphm', 'DigitalInvoiceNo']);
  if (!invoiceNo || !/^[0-9A-Za-z-]{6,32}$/.test(invoiceNo)) {
    throw new XmlSecurityError(`missing or invalid compatible InvoiceNo: "${invoiceNo ?? ''}"`);
  }

  const rawDate = findAny(['IssueTime', 'IssueDate', 'Kprq', 'InvoiceDate']);
  const issueDate = rawDate ? normalizeDateString(rawDate) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
    throw new XmlSecurityError(`missing or invalid compatible IssueDate: "${rawDate ?? ''}"`);
  }

  const explicitDir = findAny(['Direction', 'Dir']);
  const rawDir = (explicitDir ?? '').toLowerCase();
  const rawKind = (findAny(['GeneralOrSpecialVAT', 'InvoiceKind', 'Fplx']) ?? 'normal').toLowerCase();

  let invoiceKind: ParsedEInvoice['invoiceKind'] = 'normal';
  if (rawKind.includes('red') && rawKind.includes('spec')) invoiceKind = 'red_special';
  else if (rawKind.includes('red') || rawKind.includes('红')) invoiceKind = 'red_normal';
  else if (rawKind.includes('spec') || rawKind.includes('专') || rawKind === '01') invoiceKind = 'special';

  const docType: ParsedEInvoice['docType'] =
    invoiceKind === 'red_normal' || invoiceKind === 'red_special'
      ? 'einvoice_red'
      : rawDir === 'out'
        ? 'einvoice_out'
        : 'einvoice_in';

  const sellerName =
    (sellerInfo ? findChildText(sellerInfo, ['SellerName', 'Name', 'XsfMc', 'Mc']) : undefined) ??
    findAny(['SellerName', 'XsfMc']) ??
    '';
  const sellerTaxId =
    (sellerInfo ? findChildText(sellerInfo, ['SellerIdNum', 'TaxId', 'XsfNsrsbh', 'Nsrsbh']) : undefined) ??
    findAny(['SellerIdNum', 'XsfNsrsbh']) ??
    '';
  const buyerName =
    (buyerInfo ? findChildText(buyerInfo, ['BuyerName', 'Name', 'GmfMc', 'Mc']) : undefined) ??
    findAny(['BuyerName', 'GmfMc']) ??
    '';
  const buyerTaxId =
    (buyerInfo ? findChildText(buyerInfo, ['BuyerIdNum', 'TaxId', 'GmfNsrsbh', 'Nsrsbh']) : undefined) ??
    findAny(['BuyerIdNum', 'GmfNsrsbh']) ??
    '';

  if (!sellerName || !buyerName) {
    throw new XmlSecurityError('compatible XML missing Seller/Buyer name');
  }

  const totalExStr = findAny(['TotalAmWithoutTax', 'AmountExTax', 'Hjje']);
  const totalTaxStr = findAny(['TotalTaxAm', 'TaxAmount', 'Hjse']);
  const totalIncStr = findAny(['TotalTax-includedAmount', 'TotalTaxIncludedAmount', 'AmountIncTax', 'Jshj']);

  if (!totalExStr || !totalTaxStr || !totalIncStr) {
    throw new XmlSecurityError('compatible XML missing total ex-tax / tax / inc-tax fields');
  }

  const totalExTaxCents = parseYuanToCents(totalExStr);
  const totalTaxCents = parseYuanToCents(totalTaxStr);
  const totalIncTaxCents = parseYuanToCents(totalIncStr);
  if (totalExTaxCents + totalTaxCents !== totalIncTaxCents) {
    throw new XmlSecurityError('compatible XML totals mismatch: exTax + tax != incTax');
  }

  const itemsContainer =
    findFirstChild(eiInfo, ['IssuItemInformationList', 'Items', 'Mxs', 'LineItems']) ??
    findFirstChild(root, ['IssuItemInformationList', 'Items', 'Mxs', 'LineItems']) ??
    eiInfo;
  const itemNodes = itemsContainer.children.filter((c) => {
    const ln = localTagName(c.tag).toLowerCase();
    return ln === 'issuiteminformation' || ln === 'item' || ln === 'mx' || ln === 'lineitem';
  });

  const lines: ParsedEInvoiceLine[] = [];
  if (itemNodes.length > 0) {
    let sumEx = 0n;
    let sumTax = 0n;
    itemNodes.forEach((node, idx) => {
      const itemName = findChildText(node, ['ItemName', 'Name', 'Xmmc']) ?? `明细行${idx + 1}`;
      const taxClassCode = findChildText(node, ['SphFwssflhbbm', 'TaxClassCode', 'Spbm']) ?? null;
      const exStr = findChildText(node, ['Amount', 'AmountExTax', 'Xmje']) ?? '0.00';
      const taxStr = findChildText(node, ['ComTaxAm', 'TaxAmount', 'Se']) ?? '0.00';
      const ex = parseYuanToCents(exStr);
      const tax = parseYuanToCents(taxStr);
      const rawRate = findChildText(node, ['TaxRate', 'Slv']) ?? '';
      const taxRateBps = rawRate ? parseRateDecimalToBps(normalizeRateString(rawRate)) : null;
      const taxTreatment: ParsedEInvoiceLine['taxTreatment'] =
        tax === 0n && (rawRate === '0' || rawRate === '0%' || rawRate === '免税') ? 'exempt' : 'taxable';
      sumEx += ex;
      sumTax += tax;
      lines.push({
        lineNo: idx + 1,
        itemName,
        taxClassCode,
        amountExTaxCents: ex,
        taxCents: tax,
        amountIncTaxCents: ex + tax,
        taxRateBps,
        taxTreatment,
      });
    });
    if (sumEx !== totalExTaxCents || sumTax !== totalTaxCents) {
      throw new XmlSecurityError('compatible XML item lines do not reconcile with header totals');
    }
  } else {
    lines.push({
      lineNo: 1,
      itemName: '数电票汇总项目',
      taxClassCode: null,
      amountExTaxCents: totalExTaxCents,
      taxCents: totalTaxCents,
      amountIncTaxCents: totalIncTaxCents,
      taxRateBps: null,
      taxTreatment: totalTaxCents === 0n ? 'exempt' : 'taxable',
    });
  }

  return {
    specVersion: COMPAT_EINVOICE_XML_SPEC,
    invoiceNo,
    docType,
    invoiceKind,
    relatedBlueInvoiceNo: findChildText(basicInfo, ['OriginalInvoiceNo', 'RelatedBlueInvoiceNo']) ?? null,
    issueDate,
    currency: findChildText(eiInfo, ['Currency', 'Bz']) ?? 'CNY',
    sellerName,
    sellerTaxId,
    buyerName,
    buyerTaxId,
    totalExTaxCents,
    totalTaxCents,
    totalIncTaxCents,
    lines,
  };
}

export function parseWhitelistedEInvoiceXml(xmlText: string): ParsedEInvoice {
  const root = parseSafeXml(xmlText);
  const rootLocal = localTagName(root.tag);
  if (rootLocal !== 'EInvoice') {
    if (
      rootLocal === 'EInvoiceData' ||
      rootLocal === 'EI' ||
      rootLocal === 'Invoice' ||
      rootLocal === 'Fpxx'
    ) {
      return parseCompatEInvoiceXml(root);
    }
    throw new XmlSecurityError(`unsupported XML root element <${root.tag}>; expected <EInvoice>`);
  }

  const specVersionNode = getUniqueChild(root, 'SpecVersion');
  if (!specVersionNode) {
    // Common real e-invoice <EInvoice> wrapper without <SpecVersion>
    return parseCompatEInvoiceXml(root);
  }
  const specVersion = specVersionNode.text.trim();
  if (specVersion !== SUPPORTED_EINVOICE_XML_SPEC) {
    throw new XmlSecurityError(
      `unsupported e-invoice XML SpecVersion "${specVersion}"; only "${SUPPORTED_EINVOICE_XML_SPEC}" is accepted in MVP`,
    );
  }

  const invoiceNo = requireChildText(root, 'InvoiceNo');
  if (!/^[0-9A-Za-z-]{6,32}$/.test(invoiceNo)) {
    throw new XmlSecurityError(`invalid InvoiceNo format: "${invoiceNo}"`);
  }

  const rawDir = requireChildText(root, 'Direction');
  const rawKind = requireChildText(root, 'InvoiceKind');
  if (rawKind !== 'normal' && rawKind !== 'special' && rawKind !== 'red_normal' && rawKind !== 'red_special') {
    throw new XmlSecurityError(`unsupported InvoiceKind: "${rawKind}"`);
  }

  let docType: ParsedEInvoice['docType'];
  if (rawKind === 'red_normal' || rawKind === 'red_special') {
    docType = 'einvoice_red';
  } else if (rawDir === 'out') {
    docType = 'einvoice_out';
  } else if (rawDir === 'in') {
    docType = 'einvoice_in';
  } else {
    throw new XmlSecurityError(`invalid Direction: "${rawDir}"`);
  }

  const relatedBlueInvoiceNo = getUniqueChild(root, 'RelatedBlueInvoiceNo')?.text.trim() || null;
  if (docType === 'einvoice_red' && !relatedBlueInvoiceNo) {
    throw new XmlSecurityError('red invoice requires <RelatedBlueInvoiceNo>');
  }

  const issueDate = requireChildText(root, 'IssueDate');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
    throw new XmlSecurityError(`invalid IssueDate: "${issueDate}"`);
  }

  const currency = getUniqueChild(root, 'Currency')?.text.trim() || 'CNY';
  const seller = getUniqueChild(root, 'Seller');
  const buyer = getUniqueChild(root, 'Buyer');
  if (!seller || !buyer) throw new XmlSecurityError('missing <Seller> or <Buyer>');

  const sellerName = requireChildText(seller, 'Name');
  const sellerTaxId = requireChildText(seller, 'TaxId');
  const buyerName = requireChildText(buyer, 'Name');
  const buyerTaxId = requireChildText(buyer, 'TaxId');

  const totals = getUniqueChild(root, 'Totals');
  if (!totals) throw new XmlSecurityError('missing <Totals>');
  const totalExTaxCents = parseYuanToCents(requireChildText(totals, 'AmountExTax'));
  const totalTaxCents = parseYuanToCents(requireChildText(totals, 'TaxAmount'));
  const totalIncTaxCents = parseYuanToCents(requireChildText(totals, 'AmountIncTax'));

  if (totalExTaxCents + totalTaxCents !== totalIncTaxCents) {
    throw new XmlSecurityError('header Totals mismatch: AmountExTax + TaxAmount != AmountIncTax');
  }

  const itemsContainer = getUniqueChild(root, 'Items');
  if (!itemsContainer) throw new XmlSecurityError('missing <Items>');
  const itemNodes = itemsContainer.children.filter((c) => c.tag === 'Item');
  if (itemNodes.length === 0) throw new XmlSecurityError('<Items> must contain at least one <Item>');

  let sumExTax = 0n;
  let sumTax = 0n;
  let sumIncTax = 0n;
  const lines: ParsedEInvoiceLine[] = [];

  itemNodes.forEach((node, idx) => {
    const itemName = requireChildText(node, 'Name');
    const taxClassCode = getUniqueChild(node, 'TaxClassCode')?.text.trim() || null;
    const amountExTaxCents = parseYuanToCents(requireChildText(node, 'AmountExTax'));
    const taxCents = parseYuanToCents(requireChildText(node, 'TaxAmount'));
    const amountIncTaxCents = parseYuanToCents(requireChildText(node, 'AmountIncTax'));

    if (amountExTaxCents + taxCents !== amountIncTaxCents) {
      throw new XmlSecurityError(`line ${idx + 1} mismatch: AmountExTax + TaxAmount != AmountIncTax`);
    }

    const rawTreatment = getUniqueChild(node, 'TaxTreatment')?.text.trim() || 'manual_review';
    const taxTreatment: ParsedEInvoiceLine['taxTreatment'] =
      rawTreatment === 'taxable' ||
      rawTreatment === 'exempt' ||
      rawTreatment === 'zero_rate' ||
      rawTreatment === 'non_taxable'
        ? rawTreatment
        : 'manual_review';

    const rawRate = getUniqueChild(node, 'TaxRate')?.text.trim() || '';
    const taxRateBps = rawRate ? parseRateDecimalToBps(rawRate) : null;

    if (taxTreatment === 'exempt' || taxTreatment === 'zero_rate' || taxTreatment === 'non_taxable') {
      if (taxCents !== 0n) {
        throw new XmlSecurityError(`line ${idx + 1} marked ${taxTreatment} but TaxAmount != 0`);
      }
    } else if (taxTreatment === 'taxable' && taxRateBps !== null) {
      const expected = computeTaxFromExTax(amountExTaxCents, taxRateBps).taxCents;
      const diff = expected > taxCents ? expected - taxCents : taxCents - expected;
      // Allow at most 1 cent rounding variance against issuer XML
      if (diff > 1n) {
        throw new XmlSecurityError(
          `line ${idx + 1} tax amount mismatch vs rate (${formatCentsToYuan(taxCents)} vs expected ${formatCentsToYuan(expected)})`,
        );
      }
    }

    sumExTax += amountExTaxCents;
    sumTax += taxCents;
    sumIncTax += amountIncTaxCents;

    lines.push({
      lineNo: idx + 1,
      itemName,
      taxClassCode,
      amountExTaxCents,
      taxCents,
      amountIncTaxCents,
      taxRateBps,
      taxTreatment,
    });
  });

  if (sumExTax !== totalExTaxCents || sumTax !== totalTaxCents || sumIncTax !== totalIncTaxCents) {
    throw new XmlSecurityError('sum of <Items> does not reconcile with header <Totals>');
  }

  return {
    specVersion,
    invoiceNo,
    docType,
    invoiceKind: rawKind,
    relatedBlueInvoiceNo,
    issueDate,
    currency,
    sellerName,
    sellerTaxId,
    buyerName,
    buyerTaxId,
    totalExTaxCents,
    totalTaxCents,
    totalIncTaxCents,
    lines,
  };
}

/**
 * Local user staging helper: copies a user-selected local file into the controlled imports dir
 * and registers a controlled `importId`. MCP/AI tools NEVER call this with arbitrary paths!
 */
export function registerControlledImport(
  handle: BookHandle,
  params: {
    sourceKind: 'einvoice_xml' | 'contract_text' | 'bank_receipt_json';
    localFilePath: string;
  },
): { importId: string; sha256: string; byteSize: number } {
  if (!existsSync(params.localFilePath)) {
    throw new ControlledImportError('selected local file does not exist');
  }
  const st = statSync(params.localFilePath);
  if (!st.isFile()) {
    throw new ControlledImportError('selected path is not a regular file');
  }
  if (st.size > MAX_XML_BYTES * 2) {
    throw new ControlledImportError(`file exceeds staging size limit (${st.size} bytes)`);
  }

  const buf = readFileSync(params.localFilePath);
  const sha256 = sha256Buffer(buf);
  const importId = `imp_${randomUUID().slice(0, 12)}`;
  const ext = path.extname(params.localFilePath).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.bin';
  const storedRelPath = path.posix.join('imports', `${importId}${ext}`);
  const dest = resolveSafeSubpath(handle.dataDir, storedRelPath);
  ensurePrivateDir(path.dirname(dest));
  writeFileSync(dest, buf);
  ensurePrivateFile(dest);

  const originalFilename = path.basename(params.localFilePath);
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO controlled_imports (
           id, book_id, source_kind, original_filename, stored_rel_path,
           sha256, byte_size, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'registered', ?)`,
      )
      .run(importId, handle.bookId, params.sourceKind, originalFilename, storedRelPath, sha256, buf.length, new Date().toISOString());
  });

  return { importId, sha256, byteSize: buf.length };
}

export function registerControlledImportBuffer(
  handle: BookHandle,
  params: {
    sourceKind: 'einvoice_xml' | 'contract_text' | 'bank_receipt_json';
    originalFilename: string;
    content: Buffer;
  },
): { importId: string; sha256: string; byteSize: number } {
  if (params.content.length === 0) {
    throw new ControlledImportError('uploaded file is empty');
  }
  if (params.content.length > MAX_XML_BYTES * 2) {
    throw new ControlledImportError(`file exceeds staging size limit (${params.content.length} bytes)`);
  }
  const sha256 = sha256Buffer(params.content);
  const importId = `imp_${randomUUID().slice(0, 12)}`;
  const safeBase = path.basename(params.originalFilename).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  const ext = path.extname(safeBase).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.xml';
  const storedRelPath = path.posix.join('imports', `${importId}${ext}`);
  const dest = resolveSafeSubpath(handle.dataDir, storedRelPath);
  ensurePrivateDir(path.dirname(dest));
  writeFileSync(dest, params.content);
  ensurePrivateFile(dest);

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO controlled_imports (
           id, book_id, source_kind, original_filename, stored_rel_path,
           sha256, byte_size, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'registered', ?)`,
      )
      .run(
        importId,
        handle.bookId,
        params.sourceKind,
        safeBase || `${importId}${ext}`,
        storedRelPath,
        sha256,
        params.content.length,
        new Date().toISOString(),
      );
  });

  return { importId, sha256, byteSize: params.content.length };
}

export interface IngestEInvoiceResult {
  documentId: string;
  invoiceNo: string | null;
  status: 'ingested' | 'exception';
  mergedArtifact: boolean;
  exceptionReason: string | null;
  titleMismatch: boolean;
  titleMismatchReason: string | null;
  verificationStatus: 'unverified';
  usageConfirmStatus: 'not_confirmed';
  notice: string;
}

function normalizeCompanyName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s()（）[\]【】·.,，。'"“”‘’]/g, '');
}

/**
 * Compares invoice seller/buyer title & taxId against the book's company_profile.
 * Also corrects docType direction for compatible XMLs lacking an explicit <Direction> tag:
 * if seller matches our company profile, classify as 'einvoice_out' so it cannot be reimbursed as expense!
 */
function reconcileDirectionAndTitle(
  handle: BookHandle,
  parsed: ParsedEInvoice,
): { docType: ParsedEInvoice['docType']; mismatch: boolean; reason: string | null; profileMissing: boolean } {
  const profile = handle.db
    .prepare(`SELECT legal_name, tax_id FROM company_profile WHERE book_id = ?`)
    .get(handle.bookId) as { legal_name: string; tax_id: string | null } | undefined;
  if (!profile) {
    return { docType: parsed.docType, mismatch: false, reason: null, profileMissing: true };
  }

  const companyNorm = normalizeCompanyName(profile.legal_name);
  const companyTax = profile.tax_id?.trim().toUpperCase() || '';
  const sellerMatches =
    (companyTax && parsed.sellerTaxId.trim().toUpperCase() === companyTax) ||
    normalizeCompanyName(parsed.sellerName) === companyNorm;
  const buyerMatches =
    (companyTax && parsed.buyerTaxId.trim().toUpperCase() === companyTax) ||
    normalizeCompanyName(parsed.buyerName) === companyNorm;

  // Auto-detect outgoing invoices for compatible XMLs where seller is ourselves
  let docType = parsed.docType;
  if (
    parsed.specVersion === COMPAT_EINVOICE_XML_SPEC &&
    docType === 'einvoice_in' &&
    sellerMatches &&
    !buyerMatches
  ) {
    docType = 'einvoice_out';
  }

  if (docType !== 'einvoice_in') {
    return { docType, mismatch: false, reason: null, profileMissing: false };
  }
  const reasons: string[] = [];
  if (normalizeCompanyName(parsed.buyerName) !== companyNorm) {
    reasons.push(`抬头不符：票面购买方「${parsed.buyerName}」≠ 本主体「${profile.legal_name}」`);
  }
  if (companyTax && parsed.buyerTaxId && parsed.buyerTaxId.trim().toUpperCase() !== companyTax) {
    reasons.push(`税号不符：票面购买方税号与本主体档案不一致`);
  }
  return reasons.length > 0
    ? { docType, mismatch: true, reason: reasons.join('；'), profileMissing: false }
    : { docType, mismatch: false, reason: null, profileMissing: false };
}

function translateXmlErrorToZh(raw: string): string {
  const s = raw.trim();
  if (/unterminated opening tag|unclosed XML tag|mismatched closing tag|unterminated closing tag/i.test(s)) {
    return 'XML 标签未闭合或结构不匹配，文件可能已损坏';
  }
  if (/DOCTYPE|ENTITY|SYSTEM\/PUBLIC|forbidden|conditional sections|processing instruction/i.test(s)) {
    return '检测到不安全的 XML 声明或外部引用，已按安全策略拦截';
  }
  if (/empty/i.test(s)) return 'XML 文件内容为空';
  if (/exceeds max size/i.test(s)) return 'XML 文件超过大小限制（最大 512KB）';
  if (/unsupported XML root element/i.test(s)) return '不是受支持的数电票 XML 格式（根节点不匹配）';
  if (/unsupported e-invoice XML SpecVersion/i.test(s)) return '数电票 XML 版本暂不支持，请确认文件来源';
  if (/totals mismatch|reconcile/i.test(s)) return '票面明细金额与合计金额对不上，请核对原件';
  if (/invalid .*InvoiceNo/i.test(s)) return '发票号码缺失或格式异常';
  if (/invalid .*IssueDate/i.test(s)) return '开票日期缺失或格式异常';
  if (/missing /i.test(s)) return '缺少必要发票字段，请确认是否为完整数电票 XML';
  return /[\u4e00-\u9fa5]/.test(s) ? s : `XML 格式或内容异常：${s}`;
}

/**
 * Ingests an e-invoice XML strictly by controlled `importId` (NEVER accepts arbitrary file_path!).
 * On malformed / unsupported / conflicting duplicate invoice, places record in manual exception queue.
 */
export function ingestEInvoiceByImportId(
  handle: BookHandle,
  params: {
    importId: string;
    contractId?: string;
    milestoneId?: string;
    partyId?: string;
    sourceChannel?: 'manual_upload' | 'local_maildir' | 'imap' | 'controlled_import';
    expenseCategory?: string;
    isPaperInvoice?: boolean;
    actorKind?: 'human' | 'mcp_tool';
    actorId?: string;
  },
): IngestEInvoiceResult {
  if ('file_path' in params || 'filePath' in params || 'repo_path' in params || 'repoPath' in params) {
    throw new ControlledImportError('arbitrary file_path / repo_path parameters are forbidden; pass controlled importId only');
  }

  const imp = handle.db
    .prepare(
      `SELECT id, source_kind, original_filename, stored_rel_path, sha256, byte_size
       FROM controlled_imports WHERE id = ?`,
    )
    .get(params.importId) as
    | {
        id: string;
        source_kind: string;
        original_filename: string;
        stored_rel_path: string;
        sha256: string;
        byte_size: bigint;
      }
    | undefined;

  if (!imp) {
    throw new ControlledImportError(`controlled importId not found: ${params.importId}`);
  }
  if (imp.source_kind !== 'einvoice_xml') {
    throw new ControlledImportError(`importId ${params.importId} is ${imp.source_kind}, expected einvoice_xml`);
  }

  const filePath = resolveSafeSubpath(handle.dataDir, imp.stored_rel_path);
  const rawBuf = readFileSync(filePath);
  if (sha256Buffer(rawBuf) !== imp.sha256) {
    throw new ControlledImportError(`staged file SHA-256 integrity mismatch for importId ${params.importId}`);
  }

  let parsed: ParsedEInvoice;
  try {
    parsed = parseWhitelistedEInvoiceXml(rawBuf.toString('utf8'));
  } catch (err) {
    const rawReason = err instanceof Error ? err.message : String(err);
    const reason = translateXmlErrorToZh(rawReason);
    const docId = `doc_exc_${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const artifactRel = path.posix.join('artifacts', `${docId}_raw.xml`);
    copyFileSync(filePath, resolveSafeSubpath(handle.dataDir, artifactRel));
    ensurePrivateFile(resolveSafeSubpath(handle.dataDir, artifactRel));

    withWriteTransaction(handle.db, () => {
      handle.db
        .prepare(
          `INSERT INTO documents (
             id, book_id, contract_id, milestone_id, doc_type, dedup_namespace, dedup_key,
             raw_format, verification_status, usage_confirm_status, status, exception_reason,
             content_hash, parsed_json, created_at
           ) VALUES (?, ?, ?, ?, 'expense_receipt', 'parse_exception', ?, 'xml', 'unverified', 'not_confirmed', 'exception', ?, ?, '{}', ?)`,
        )
        .run(docId, handle.bookId, params.contractId ?? null, params.milestoneId ?? null, `${imp.id}:${imp.sha256}`, reason, imp.sha256, now);

      handle.db
        .prepare(
          `INSERT INTO document_artifacts (id, document_id, format, original_filename, stored_rel_path, sha256, byte_size, created_at)
           VALUES (?, ?, 'xml', ?, ?, ?, ?, ?)`,
        )
        .run(`art_${randomUUID().slice(0, 10)}`, docId, imp.original_filename, artifactRel, imp.sha256, Number(imp.byte_size), now);

      handle.db
        .prepare(`UPDATE controlled_imports SET status = 'exception', exception_reason = ? WHERE id = ?`)
        .run(reason, imp.id);

      writeAuditLog(handle, {
        eventType: 'einvoice_ingest_exception',
        actorKind: params.actorKind ?? 'human',
        actorId: params.actorId ?? 'local_operator',
        targetType: 'document',
        targetId: docId,
        detail: { importId: imp.id, reason },
      });
    });

    return {
      documentId: docId,
      invoiceNo: null,
      status: 'exception',
      mergedArtifact: false,
      exceptionReason: reason,
      titleMismatch: false,
      titleMismatchReason: null,
      verificationStatus: 'unverified',
      usageConfirmStatus: 'not_confirmed',
      notice: 'XML 解析/版本/安全校验失败，已强制进入人工复核异常队列，未自动入账。',
    };
  }

  const contentHash = createHash('sha256')
    .update(
      JSON.stringify({
        specVersion: parsed.specVersion,
        invoiceNo: parsed.invoiceNo,
        docType: parsed.docType,
        invoiceKind: parsed.invoiceKind,
        issueDate: parsed.issueDate,
        totalExTaxCents: parsed.totalExTaxCents.toString(),
        totalTaxCents: parsed.totalTaxCents.toString(),
        totalIncTaxCents: parsed.totalIncTaxCents.toString(),
        lines: parsed.lines.map((l) => ({
          itemName: l.itemName,
          ex: l.amountExTaxCents.toString(),
          tax: l.taxCents.toString(),
          inc: l.amountIncTaxCents.toString(),
          rate: l.taxRateBps?.toString() ?? null,
          tr: l.taxTreatment,
        })),
      }),
    )
    .digest('hex');

  const now = new Date().toISOString();

  return withWriteTransaction(handle.db, () => {
    const titleCheck = reconcileDirectionAndTitle(handle, parsed);
    const effectiveDocType = titleCheck.docType;

    // Cross-channel hard dedup: match invoice number across ALL doc_types (blocks XML + paper double entry!)
    const existing = handle.db
      .prepare(
        `SELECT id, doc_type, content_hash, status, raw_format, is_paper_invoice, total_inc_tax_cents
         FROM documents
         WHERE dedup_namespace = 'cn_einvoice_no' AND dedup_key = ?
         LIMIT 1`,
      )
      .get(parsed.invoiceNo) as
      | {
          id: string;
          doc_type: string;
          content_hash: string;
          status: 'ingested' | 'matched' | 'exception';
          raw_format: string;
          is_paper_invoice: bigint;
          total_inc_tax_cents: bigint | null;
        }
      | undefined;

    if (existing) {
      // Safe XML original attachment when upgrading a manually entered paper invoice with identical invoiceNo & total!
      if (
        existing.raw_format === 'manual' &&
        existing.is_paper_invoice === 1n &&
        existing.total_inc_tax_cents === parsed.totalIncTaxCents
      ) {
        const artifactRel = path.posix.join('artifacts', `${existing.id}_${imp.sha256.slice(0, 12)}.xml`);
        const dst = resolveSafeSubpath(handle.dataDir, artifactRel);
        if (!existsSync(dst)) {
          copyFileSync(filePath, dst);
          ensurePrivateFile(dst);
        }
        handle.db
          .prepare(
            `INSERT OR IGNORE INTO document_artifacts (id, document_id, format, original_filename, stored_rel_path, sha256, byte_size, created_at)
             VALUES (?, ?, 'xml', ?, ?, ?, ?, ?)`,
          )
          .run(`art_${randomUUID().slice(0, 10)}`, existing.id, imp.original_filename, artifactRel, imp.sha256, Number(imp.byte_size), now);
        handle.db.prepare(`UPDATE controlled_imports SET status = 'processed' WHERE id = ?`).run(imp.id);
        return {
          documentId: existing.id,
          invoiceNo: parsed.invoiceNo,
          status: existing.status === 'exception' ? 'exception' : 'ingested',
          mergedArtifact: true,
          exceptionReason: null,
          titleMismatch: false,
          titleMismatchReason: null,
          verificationStatus: 'unverified',
          usageConfirmStatus: 'not_confirmed',
          notice: '已将数电票 XML 原件安全挂接至同票号同金额的已有纸票记录，未重复建票。',
        };
      }

      if (existing.doc_type !== effectiveDocType || existing.content_hash !== contentHash) {
        // NEVER corrupt an existing valid / matched invoice! Store conflict as a separate exception row.
        const reason = `同票号 ${parsed.invoiceNo} 出现不同内容（金额/税额/明细冲突），已保留原记录未覆盖，本次冲突票据已单独隔离至异常队列`;
        const excDocId = `doc_exc_${randomUUID().slice(0, 10)}`;
        const artifactRel = path.posix.join('artifacts', `${excDocId}_conflict.xml`);
        copyFileSync(filePath, resolveSafeSubpath(handle.dataDir, artifactRel));
        ensurePrivateFile(resolveSafeSubpath(handle.dataDir, artifactRel));
        handle.db
          .prepare(
            `INSERT INTO documents (
               id, book_id, contract_id, milestone_id, doc_type, dedup_namespace, dedup_key,
               invoice_no, raw_format, verification_status, usage_confirm_status, status, exception_reason,
               content_hash, parsed_json, seller_name, buyer_name, created_at
             ) VALUES (?, ?, ?, ?, 'expense_receipt', 'conflict_exception', ?, ?, 'xml', 'unverified', 'not_confirmed', 'exception', ?, ?, '{}', ?, ?, ?)`,
          )
          .run(
            excDocId,
            handle.bookId,
            params.contractId ?? null,
            params.milestoneId ?? null,
            `${imp.id}:${imp.sha256}`,
            parsed.invoiceNo,
            reason,
            imp.sha256,
            parsed.sellerName,
            parsed.buyerName,
            now,
          );
        handle.db
          .prepare(
            `INSERT INTO document_artifacts (id, document_id, format, original_filename, stored_rel_path, sha256, byte_size, created_at)
             VALUES (?, ?, 'xml', ?, ?, ?, ?, ?)`,
          )
          .run(`art_${randomUUID().slice(0, 10)}`, excDocId, imp.original_filename, artifactRel, imp.sha256, Number(imp.byte_size), now);
        handle.db
          .prepare(`UPDATE controlled_imports SET status = 'exception', exception_reason = ? WHERE id = ?`)
          .run(reason, imp.id);
        writeAuditLog(handle, {
          eventType: 'einvoice_conflict_detected',
          actorKind: params.actorKind ?? 'human',
          actorId: params.actorId ?? 'local_operator',
          targetType: 'document',
          targetId: excDocId,
          detail: { importId: imp.id, invoiceNo: parsed.invoiceNo, preservedDocumentId: existing.id },
        });
        return {
          documentId: excDocId,
          invoiceNo: parsed.invoiceNo,
          status: 'exception',
          mergedArtifact: false,
          exceptionReason: reason,
          titleMismatch: false,
          titleMismatchReason: null,
          verificationStatus: 'unverified',
          usageConfirmStatus: 'not_confirmed',
          notice: reason,
        };
      }

      // Same logical invoice, same content -> merge artifact cleanly!
      const artifactRel = path.posix.join('artifacts', `${existing.id}_${imp.sha256.slice(0, 12)}.xml`);
      const dst = resolveSafeSubpath(handle.dataDir, artifactRel);
      if (!existsSync(dst)) {
        copyFileSync(filePath, dst);
        ensurePrivateFile(dst);
      }
      handle.db
        .prepare(
          `INSERT OR IGNORE INTO document_artifacts (id, document_id, format, original_filename, stored_rel_path, sha256, byte_size, created_at)
           VALUES (?, ?, 'xml', ?, ?, ?, ?, ?)`,
        )
        .run(`art_${randomUUID().slice(0, 10)}`, existing.id, imp.original_filename, artifactRel, imp.sha256, Number(imp.byte_size), now);
      handle.db.prepare(`UPDATE controlled_imports SET status = 'processed' WHERE id = ?`).run(imp.id);

      return {
        documentId: existing.id,
        invoiceNo: parsed.invoiceNo,
        status: existing.status === 'exception' ? 'exception' : 'ingested',
        mergedArtifact: true,
        exceptionReason: null,
        titleMismatch: false,
        titleMismatchReason: null,
        verificationStatus: 'unverified',
        usageConfirmStatus: 'not_confirmed',
        notice: '已去重跳过：同票号同内容重复导入，已保留原记录并合并原件。',
      };
    }

    const docId = `doc_${randomUUID().slice(0, 12)}`;
    const artifactRel = path.posix.join('artifacts', `${docId}_${imp.sha256.slice(0, 12)}.xml`);
    copyFileSync(filePath, resolveSafeSubpath(handle.dataDir, artifactRel));
    ensurePrivateFile(resolveSafeSubpath(handle.dataDir, artifactRel));

    const parsedJson = JSON.stringify({
      specVersion: parsed.specVersion,
      invoiceNo: parsed.invoiceNo,
      invoiceKind: parsed.invoiceKind,
      relatedBlueInvoiceNo: parsed.relatedBlueInvoiceNo,
      issueDate: parsed.issueDate,
      currency: parsed.currency,
      totalExTaxYuan: formatCentsToYuan(parsed.totalExTaxCents),
      totalTaxYuan: formatCentsToYuan(parsed.totalTaxCents),
      totalIncTaxYuan: formatCentsToYuan(parsed.totalIncTaxCents),
      // Do NOT store raw tax IDs in audit logs; parsed_json stays inside private ledger DB.
      sellerName: parsed.sellerName,
      buyerName: parsed.buyerName,
    });

    handle.db
      .prepare(
        `INSERT INTO documents (
           id, book_id, contract_id, milestone_id, party_id, doc_type, dedup_namespace, dedup_key,
           invoice_no, invoice_kind, related_blue_invoice_no, issue_date,
           total_ex_tax_cents, total_tax_cents, total_inc_tax_cents, currency,
           raw_format, spec_version, verification_status, usage_confirm_status,
           status, content_hash, parsed_json, buyer_name, buyer_tax_id, seller_name, seller_tax_id,
           source_channel, is_paper_invoice, title_mismatch, title_mismatch_reason, expense_category, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'cn_einvoice_no', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'xml', ?, 'unverified', 'not_confirmed', 'ingested', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        docId,
        handle.bookId,
        params.contractId ?? null,
        params.milestoneId ?? null,
        params.partyId ?? null,
        effectiveDocType,
        parsed.invoiceNo,
        parsed.invoiceNo,
        parsed.invoiceKind,
        parsed.relatedBlueInvoiceNo,
        parsed.issueDate,
        parsed.totalExTaxCents,
        parsed.totalTaxCents,
        parsed.totalIncTaxCents,
        parsed.currency,
        parsed.specVersion,
        contentHash,
        parsedJson,
        parsed.buyerName,
        parsed.buyerTaxId,
        parsed.sellerName,
        parsed.sellerTaxId,
        params.sourceChannel ?? 'controlled_import',
        params.isPaperInvoice ? 1 : 0,
        titleCheck.mismatch ? 1 : 0,
        titleCheck.reason,
        params.expenseCategory ?? null,
        now,
      );

    const insLine = handle.db.prepare(
      `INSERT INTO document_lines (
         id, document_id, line_no, item_name, tax_class_code,
         amount_ex_tax_cents, tax_cents, amount_inc_tax_cents, tax_rate_bps, tax_treatment
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of parsed.lines) {
      insLine.run(
        `dl_${randomUUID().slice(0, 12)}`,
        docId,
        l.lineNo,
        l.itemName,
        l.taxClassCode,
        l.amountExTaxCents,
        l.taxCents,
        l.amountIncTaxCents,
        l.taxRateBps,
        l.taxTreatment,
      );
    }

    handle.db
      .prepare(
        `INSERT INTO document_artifacts (id, document_id, format, original_filename, stored_rel_path, sha256, byte_size, created_at)
         VALUES (?, ?, 'xml', ?, ?, ?, ?, ?)`,
      )
      .run(`art_${randomUUID().slice(0, 10)}`, docId, imp.original_filename, artifactRel, imp.sha256, Number(imp.byte_size), now);

    handle.db.prepare(`UPDATE controlled_imports SET status = 'processed' WHERE id = ?`).run(imp.id);

    writeAuditLog(handle, {
      eventType: 'einvoice_ingested',
      actorKind: params.actorKind ?? 'human',
      actorId: params.actorId ?? 'local_operator',
      targetType: 'document',
      targetId: docId,
      detail: {
        importId: imp.id,
        docType: parsed.docType,
        invoiceKind: parsed.invoiceKind,
        lineCount: parsed.lines.length,
        totalIncTaxCents: parsed.totalIncTaxCents.toString(),
      },
    });

    return {
      documentId: docId,
      invoiceNo: parsed.invoiceNo,
      status: 'ingested',
      mergedArtifact: false,
      exceptionReason: null,
      titleMismatch: titleCheck.mismatch,
      titleMismatchReason: titleCheck.reason,
      verificationStatus: 'unverified',
      usageConfirmStatus: 'not_confirmed',
      notice: titleCheck.mismatch
        ? `抬头预警：${titleCheck.reason}。解析成功不等于查验真伪或已入账。`
        : titleCheck.profileMissing
          ? '提示：尚未设置本公司开票抬头与税号，本次未执行抬头核对，请点击顶栏「公司档案」补齐。'
          : '解析成功不等于票据已查验真伪、可抵扣或已入账；查验与用途确认须另行通过官方渠道核实并记录。',
    };
  });
}
