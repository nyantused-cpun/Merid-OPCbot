/**
 * Expense Invoice Pool & Reimbursement Batch workflow (independent clean implementation).
 *
 * Security & accounting invariants:
 *   - Hard invoice dedup by invoice number (`documents`) AND batch item `UNIQUE(document_id)`.
 *   - Automatic buyer title & tax ID comparison against `company_profile` with visible mismatch warning.
 *   - Paper invoices explicitly marked (`is_paper_invoice = 1`) for single-set archive warnings.
 *   - Linking invoices to a CRM customer creates a DRAFT expense batch only.
 *   - Marking a batch "已报销" requires a trusted `HumanConfirmationToken` (local web UI / CLI only,
 *     NEVER exposed via MCP), and atomically generates an ERP draft journal entry (`借 6602 / 贷 1002 or 2202`)
 *     which itself still waits for explicit human posting confirmation!
 */

import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import type { BookHandle } from './db.js';
import { resolveSafeSubpath, withWriteTransaction } from './db.js';
import { formatCentsToYuan } from './money.js';
import {
  assertHumanConfirmation,
  createDraftEntryInTransaction,
  type HumanConfirmationToken,
  writeAuditLog,
} from './ledger.js';
import {
  ingestEInvoiceByImportId,
  type IngestEInvoiceResult,
  registerControlledImportBuffer,
} from './einvoice-xml.js';

export interface InvoiceListItem {
  id: string;
  docType: string;
  dedupNamespace: string;
  invoiceNo: string | null;
  invoiceKind: string | null;
  issueDate: string | null;
  sellerName: string | null;
  buyerName: string | null;
  totalExTaxYuan: string;
  totalTaxYuan: string;
  totalIncTaxYuan: string;
  status: 'ingested' | 'matched' | 'exception';
  exceptionReason: string | null;
  verificationStatus: string;
  verifyState: string;
  verifyChannel: string | null;
  verifyBy: string | null;
  verifyAt: string | null;
  verifyNote: string | null;
  verifyReceiptHash: string | null;
  usageConfirmStatus: string;
  titleMismatch: boolean;
  titleMismatchReason: string | null;
  isPaperInvoice: boolean;
  sourceChannel: string;
  expenseCategory: string | null;
  partyId: string | null;
  partyName: string | null;
  contractId: string | null;
  batchId: string | null;
  batchStatus: string | null;
  artifactCount: number;
  sha256: string | null;
  createdAt: string;
}

export function listInvoices(handle: BookHandle): InvoiceListItem[] {
  const rows = handle.db
    .prepare(
      `SELECT d.*, p.name AS party_name,
              ebi.batch_id, eb.status AS batch_status,
              (SELECT COUNT(*) FROM document_artifacts da WHERE da.document_id = d.id) AS artifact_count,
              (SELECT da.sha256 FROM document_artifacts da WHERE da.document_id = d.id ORDER BY da.created_at LIMIT 1) AS first_sha256
       FROM documents d
       LEFT JOIN parties p ON p.id = d.party_id
       LEFT JOIN expense_batch_items ebi ON ebi.document_id = d.id
       LEFT JOIN expense_batches eb ON eb.id = ebi.batch_id
       WHERE d.doc_type IN ('einvoice_in', 'einvoice_out', 'einvoice_red', 'expense_receipt')
       ORDER BY COALESCE(d.issue_date, substr(d.created_at, 1, 10)) DESC, d.created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    docType: String(r.doc_type),
    dedupNamespace: String(r.dedup_namespace ?? ''),
    invoiceNo: (r.invoice_no as string | null) ?? null,
    invoiceKind: (r.invoice_kind as string | null) ?? null,
    issueDate: (r.issue_date as string | null) ?? null,
    sellerName: (r.seller_name as string | null) ?? null,
    buyerName: (r.buyer_name as string | null) ?? null,
    totalExTaxYuan: formatCentsToYuan((r.total_ex_tax_cents as bigint | null) ?? 0n),
    totalTaxYuan: formatCentsToYuan((r.total_tax_cents as bigint | null) ?? 0n),
    totalIncTaxYuan: formatCentsToYuan((r.total_inc_tax_cents as bigint | null) ?? 0n),
    status: String(r.status) as InvoiceListItem['status'],
    exceptionReason: (r.exception_reason as string | null) ?? null,
    verificationStatus: String(r.verification_status),
    verifyState: String(r.verify_state ?? 'unverified'),
    verifyChannel: (r.verify_channel as string | null) ?? null,
    verifyBy: (r.verify_by as string | null) ?? null,
    verifyAt: (r.verify_at as string | null) ?? null,
    verifyNote: (r.verify_note as string | null) ?? null,
    verifyReceiptHash: (r.verify_receipt_hash as string | null) ?? null,
    usageConfirmStatus: String(r.usage_confirm_status),
    titleMismatch: (r.title_mismatch as bigint | null) === 1n,
    titleMismatchReason: (r.title_mismatch_reason as string | null) ?? null,
    isPaperInvoice: (r.is_paper_invoice as bigint | null) === 1n,
    sourceChannel: String(r.source_channel ?? 'controlled_import'),
    expenseCategory: (r.expense_category as string | null) ?? null,
    partyId: (r.party_id as string | null) ?? null,
    partyName: (r.party_name as string | null) ?? null,
    contractId: (r.contract_id as string | null) ?? null,
    batchId: (r.batch_id as string | null) ?? null,
    batchStatus: (r.batch_status as string | null) ?? null,
    artifactCount: Number(r.artifact_count ?? 0n),
    sha256: (r.first_sha256 as string | null) ?? null,
    createdAt: String(r.created_at),
  }));
}

/**
 * Controlled local upload entrypoint for browser drag-drop XML or mail intake.
 * Persists bytes to `imports/` with SHA-256 first, then invokes `ingestEInvoiceByImportId`.
 */
export function ingestXmlUpload(
  handle: BookHandle,
  params: {
    originalFilename: string;
    xmlBuffer: Buffer;
    sourceChannel: 'manual_upload' | 'local_maildir' | 'imap' | 'controlled_import';
    partyId?: string;
    contractId?: string;
    expenseCategory?: string;
    isPaperInvoice?: boolean;
    actorKind?: 'human' | 'mcp_tool';
    actorId?: string;
  },
): IngestEInvoiceResult & { importId: string; sha256: string } {
  const staged = registerControlledImportBuffer(handle, {
    sourceKind: 'einvoice_xml',
    originalFilename: params.originalFilename,
    content: params.xmlBuffer,
  });
  const res = ingestEInvoiceByImportId(handle, {
    importId: staged.importId,
    ...(params.partyId ? { partyId: params.partyId } : {}),
    ...(params.contractId ? { contractId: params.contractId } : {}),
    sourceChannel: params.sourceChannel,
    ...(params.expenseCategory ? { expenseCategory: params.expenseCategory } : {}),
    ...(params.isPaperInvoice !== undefined ? { isPaperInvoice: params.isPaperInvoice } : {}),
    actorKind: params.actorKind ?? 'human',
    actorId: params.actorId ?? 'local_operator',
  });
  return { ...res, importId: staged.importId, sha256: staged.sha256 };
}

/**
 * Marks/links a paper receipt/invoice manually into the expense pool.
 * Always flags `is_paper_invoice = 1` so single-set archive reports remind the user to keep the physical original!
 */
export function recordManualPaperExpenseInvoice(
  handle: BookHandle,
  params: {
    invoiceNo: string;
    issueDate: string;
    sellerName: string;
    buyerName: string;
    buyerTaxId?: string;
    amountExTaxCents: bigint;
    taxCents: bigint;
    partyId?: string;
    contractId?: string;
    expenseCategory?: string;
  },
): { documentId: string; titleMismatch: boolean; titleMismatchReason: string | null; profileMissing: boolean } {
  const invNo = params.invoiceNo.trim();
  if (!invNo) throw new Error('invoice number is required');

  // Cross-channel hard dedup: block paper entry if invoice number already exists (XML or paper)!
  const dupExisting = handle.db
    .prepare(
      `SELECT id, doc_type FROM documents WHERE dedup_namespace = 'cn_einvoice_no' AND dedup_key = ? LIMIT 1`,
    )
    .get(invNo) as { id: string; doc_type: string } | undefined;
  if (dupExisting) {
    throw new Error(`硬防重拦截：发票号码 ${invNo} 已在发票池存在（${dupExisting.doc_type} / ${dupExisting.id}），禁止跨通道重复登记`);
  }

  const incTax = params.amountExTaxCents + params.taxCents;
  const docId = `doc_paper_${randomUUID().slice(0, 10)}`;
  const profile = handle.db
    .prepare(`SELECT legal_name, tax_id FROM company_profile WHERE book_id = ?`)
    .get(handle.bookId) as { legal_name: string; tax_id: string | null } | undefined;

  let titleMismatch = false;
  let titleMismatchReason: string | null = null;
  const profileMissing = !profile;
  if (profile) {
    const norm = (s: string) => s.trim().toLowerCase().replace(/[\s()（）]/g, '');
    if (norm(params.buyerName) !== norm(profile.legal_name)) {
      titleMismatch = true;
      titleMismatchReason = `抬头不符：纸票购买方「${params.buyerName}」≠ 本主体「${profile.legal_name}」`;
    }
  }

  const now = new Date().toISOString();
  const contentHash = `${invNo}|${params.issueDate}|${incTax.toString()}|paper`;

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO documents (
           id, book_id, contract_id, party_id, doc_type, dedup_namespace, dedup_key,
           invoice_no, invoice_kind, issue_date,
           total_ex_tax_cents, total_tax_cents, total_inc_tax_cents, currency,
           raw_format, verification_status, usage_confirm_status, status,
           content_hash, parsed_json, buyer_name, buyer_tax_id, seller_name,
           source_channel, is_paper_invoice, title_mismatch, title_mismatch_reason, expense_category, created_at
         ) VALUES (?, ?, ?, ?, 'expense_receipt', 'cn_einvoice_no', ?, ?, 'normal', ?, ?, ?, ?, 'CNY', 'manual', 'unverified', 'not_confirmed', 'ingested', ?, ?, ?, ?, ?, 'controlled_import', 1, ?, ?, ?, ?)`,
      )
      .run(
        docId,
        handle.bookId,
        params.contractId ?? null,
        params.partyId ?? null,
        invNo,
        invNo,
        params.issueDate,
        params.amountExTaxCents,
        params.taxCents,
        incTax,
        contentHash,
        JSON.stringify({ invoiceNo: invNo, sellerName: params.sellerName, buyerName: params.buyerName, isPaperInvoice: true }),
        params.buyerName,
        params.buyerTaxId ?? null,
        params.sellerName,
        titleMismatch ? 1 : 0,
        titleMismatchReason,
        params.expenseCategory ?? 'general_admin',
        now,
      );
  });

  return { documentId: docId, titleMismatch, titleMismatchReason, profileMissing };
}

export interface ExpenseBatchItem {
  id: string;
  title: string;
  partyId: string | null;
  partyName: string | null;
  contractId: string | null;
  contractTitle: string | null;
  status: 'draft' | 'reimbursed' | 'voided';
  expenseCategory: string;
  totalExTaxYuan: string;
  totalTaxYuan: string;
  totalIncTaxYuan: string;
  itemCount: number;
  titleMismatchCount: number;
  invoiceNos: string[];
  note: string | null;
  erpEntryId: string | null;
  erpEntryStatus: string | null;
  createdAt: string;
  reimbursedAt: string | null;
  reimbursedBy: string | null;
}

export function listExpenseBatches(handle: BookHandle): ExpenseBatchItem[] {
  const rows = handle.db
    .prepare(
      `SELECT eb.*, p.name AS party_name, c.title AS contract_title, je.status AS erp_entry_status
       FROM expense_batches eb
       LEFT JOIN parties p ON p.id = eb.party_id
       LEFT JOIN contracts c ON c.id = eb.contract_id
       LEFT JOIN journal_entries je ON je.id = eb.erp_entry_id
       ORDER BY eb.created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;

  const itemStmt = handle.db.prepare(
    `SELECT d.invoice_no, d.id, COALESCE(d.title_mismatch, 0) AS title_mismatch FROM expense_batch_items ebi
     JOIN documents d ON d.id = ebi.document_id
     WHERE ebi.batch_id = ?`,
  );

  return rows.map((r) => {
    const id = String(r.id);
    const items = itemStmt.all(id) as Array<{ invoice_no: string | null; id: string; title_mismatch: bigint }>;
    return {
      id,
      title: String(r.title),
      partyId: (r.party_id as string | null) ?? null,
      partyName: (r.party_name as string | null) ?? null,
      contractId: (r.contract_id as string | null) ?? null,
      contractTitle: (r.contract_title as string | null) ?? null,
      status: String(r.status) as ExpenseBatchItem['status'],
      expenseCategory: String(r.expense_category ?? 'general_admin'),
      totalExTaxYuan: formatCentsToYuan(r.total_ex_tax_cents as bigint),
      totalTaxYuan: formatCentsToYuan(r.total_tax_cents as bigint),
      totalIncTaxYuan: formatCentsToYuan(r.total_inc_tax_cents as bigint),
      itemCount: items.length,
      titleMismatchCount: items.filter((i) => i.title_mismatch === 1n).length,
      invoiceNos: items.map((i) => i.invoice_no ?? i.id),
      note: (r.note as string | null) ?? null,
      erpEntryId: (r.erp_entry_id as string | null) ?? null,
      erpEntryStatus: (r.erp_entry_status as string | null) ?? null,
      createdAt: String(r.created_at),
      reimbursedAt: (r.reimbursed_at as string | null) ?? null,
      reimbursedBy: (r.reimbursed_by as string | null) ?? null,
    };
  });
}

/**
 * Creates a DRAFT expense batch from selected invoice documents, optionally linked to a CRM customer/contract.
 * Hard blocks duplicate reimbursement (`UNIQUE(document_id)` on `expense_batch_items`) and exception invoices.
 */
export function createExpenseBatchDraft(
  handle: BookHandle,
  params: {
    title: string;
    documentIds: string[];
    partyId?: string | null;
    contractId?: string | null;
    expenseCategory?: string;
    note?: string;
    actorKind?: 'human' | 'mcp_tool';
    actorId?: string;
  },
): {
  batchId: string;
  totalExTaxYuan: string;
  totalTaxYuan: string;
  totalIncTaxYuan: string;
  hasTitleMismatchWarning: boolean;
} {
  const title = params.title.trim();
  if (!title) throw new Error('expense batch title is required');
  const uniqueIds = [...new Set(params.documentIds.map((x) => x.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) throw new Error('at least one invoice document is required');

  const batchId = `exp_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();

  return withWriteTransaction(handle.db, () => {
    let totalEx = 0n;
    let totalTax = 0n;
    let totalInc = 0n;
    let hasMismatch = false;

    const docs: Array<{
      id: string;
      status: string;
      invoice_no: string | null;
      doc_type: string;
      verify_state: string;
      total_ex_tax_cents: bigint;
      total_tax_cents: bigint;
      total_inc_tax_cents: bigint;
      title_mismatch: bigint;
    }> = [];

    for (const docId of uniqueIds) {
      const d = handle.db
        .prepare(
          `SELECT id, status, exception_reason, dedup_namespace, invoice_no, doc_type,
                  COALESCE(verify_state, 'unverified') AS verify_state,
                  COALESCE(total_ex_tax_cents, 0) AS total_ex_tax_cents,
                  COALESCE(total_tax_cents, 0) AS total_tax_cents,
                  COALESCE(total_inc_tax_cents, 0) AS total_inc_tax_cents,
                  COALESCE(title_mismatch, 0) AS title_mismatch
           FROM documents WHERE id = ?`,
        )
        .get(docId) as
        | {
            id: string;
            status: string;
            exception_reason: string | null;
            dedup_namespace: string;
            invoice_no: string | null;
            doc_type: string;
            verify_state: string;
            total_ex_tax_cents: bigint;
            total_tax_cents: bigint;
            total_inc_tax_cents: bigint;
            title_mismatch: bigint;
          }
        | undefined;
      if (!d) throw new Error(`发票记录不存在：${docId}`);
      if (
        d.status === 'exception' ||
        (d.exception_reason && d.exception_reason.trim().length > 0) ||
        d.dedup_namespace === 'parse_exception' ||
        d.dedup_namespace === 'conflict_exception'
      ) {
        throw new Error(`异常/坏票隔离拦截：${d.invoice_no ?? d.id} 处于异常队列，物理禁止打包或报销入账`);
      }
      if (d.verify_state === 'cancelled' || d.verify_state === 'red_flushed') {
        const label = d.verify_state === 'cancelled' ? '已作废' : '已红冲';
        throw new Error(`作废/红冲硬阻断：发票 ${d.invoice_no ?? d.id} 已被标记为「${label}」，禁止勾选进入费用包报销或记账`);
      }
      if (d.doc_type !== 'einvoice_in' && d.doc_type !== 'expense_receipt') {
        throw new Error(`票据类型 ${d.doc_type}（${d.invoice_no ?? d.id}）不允许作为报销费用加入费用包（仅允许进项票与费用票，禁含销项票与红字票）`);
      }
      const dup = handle.db
        .prepare(`SELECT batch_id FROM expense_batch_items WHERE document_id = ?`)
        .get(docId) as { batch_id: string } | undefined;
      if (dup) {
        throw new Error(`硬防重拦截：发票 ${d.invoice_no ?? d.id} 已归属费用包 ${dup.batch_id}，禁止重复报销`);
      }
      if (d.title_mismatch === 1n) hasMismatch = true;
      totalEx += d.total_ex_tax_cents;
      totalTax += d.total_tax_cents;
      totalInc += d.total_inc_tax_cents;
      docs.push(d);
    }

    handle.db
      .prepare(
        `INSERT INTO expense_batches (
           id, book_id, title, party_id, contract_id, status, expense_category,
           total_ex_tax_cents, total_tax_cents, total_inc_tax_cents, note, created_at
         ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        batchId,
        handle.bookId,
        title,
        params.partyId ?? null,
        params.contractId ?? null,
        params.expenseCategory ?? 'general_admin',
        totalEx,
        totalTax,
        totalInc,
        params.note?.trim() || null,
        now,
      );

    const insItem = handle.db.prepare(
      `INSERT INTO expense_batch_items (id, batch_id, document_id, amount_ex_tax_cents, tax_cents, amount_inc_tax_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of docs) {
      insItem.run(
        `ebi_${randomUUID().slice(0, 10)}`,
        batchId,
        d.id,
        d.total_ex_tax_cents,
        d.total_tax_cents,
        d.total_inc_tax_cents,
        now,
      );
      if (params.partyId) {
        handle.db.prepare(`UPDATE documents SET party_id = ? WHERE id = ?`).run(params.partyId, d.id);
      }
      if (params.contractId) {
        handle.db.prepare(`UPDATE documents SET contract_id = ? WHERE id = ?`).run(params.contractId, d.id);
      }
    }

    writeAuditLog(handle, {
      eventType: 'expense_batch_draft_created',
      actorKind: params.actorKind ?? 'human',
      actorId: params.actorId ?? 'local_operator',
      targetType: 'expense_batch',
      targetId: batchId,
      detail: {
        itemCount: docs.length,
        totalIncTaxYuan: formatCentsToYuan(totalInc),
        partyId: params.partyId ?? null,
        hasTitleMismatchWarning: hasMismatch,
      },
    });

    return {
      batchId,
      totalExTaxYuan: formatCentsToYuan(totalEx),
      totalTaxYuan: formatCentsToYuan(totalTax),
      totalIncTaxYuan: formatCentsToYuan(totalInc),
      hasTitleMismatchWarning: hasMismatch,
    };
  });
}

function reimburseExpenseBatchCore(
  handle: BookHandle,
  params: {
    batchId: string;
    period: string;
    entryDate: string;
    creditAccountCode?: '1002' | '2202';
    acknowledgeTitleMismatch?: boolean;
  },
  confirmation: HumanConfirmationToken,
  options: { postImmediately: boolean },
): { batchId: string; erpEntryId: string; erpDraftVersion: string; postedAt: string; postedBy: string } {
  assertHumanConfirmation(confirmation);
  const now = new Date().toISOString();
  const creditCode = params.creditAccountCode ?? '1002';

  // Single BEGIN IMMEDIATE transaction guarantees atomic reimburse + journal draft (+ optional post) + audit!
  return withWriteTransaction(handle.db, () => {
    const batch = handle.db
      .prepare(
        `SELECT id, title, party_id, contract_id, status, expense_category,
                total_ex_tax_cents, total_tax_cents, total_inc_tax_cents
         FROM expense_batches WHERE id = ?`,
      )
      .get(params.batchId) as
      | {
          id: string;
          title: string;
          party_id: string | null;
          contract_id: string | null;
          status: string;
          expense_category: string | null;
          total_ex_tax_cents: bigint;
          total_tax_cents: bigint;
          total_inc_tax_cents: bigint;
        }
      | undefined;

    if (!batch) throw new Error(`未找到费用包：${params.batchId}`);
    if (batch.status !== 'draft') throw new Error(`费用包 ${batch.id} 当前状态为 ${batch.status}，不能重复报销`);
    if (batch.total_inc_tax_cents <= 0n) throw new Error('费用包合计金额必须大于 0');

    const excHit = handle.db
      .prepare(
        `SELECT d.id, d.invoice_no FROM expense_batch_items ebi
         JOIN documents d ON d.id = ebi.document_id
         WHERE ebi.batch_id = ?
           AND (d.status = 'exception'
                OR (d.exception_reason IS NOT NULL AND trim(d.exception_reason) != '')
                OR d.dedup_namespace IN ('parse_exception', 'conflict_exception'))`,
      )
      .get(batch.id) as { id: string; invoice_no: string | null } | undefined;
    if (excHit) {
      throw new Error(`异常票据 ${excHit.invoice_no ?? excHit.id} 物理禁止报销入账`);
    }

    const blockedInv = handle.db
      .prepare(
        `SELECT d.id, d.invoice_no, d.verify_state FROM expense_batch_items ebi
         JOIN documents d ON d.id = ebi.document_id
         WHERE ebi.batch_id = ? AND COALESCE(d.verify_state, 'unverified') IN ('cancelled', 'red_flushed')
         LIMIT 1`,
      )
      .get(batch.id) as { id: string; invoice_no: string | null; verify_state: string } | undefined;
    if (blockedInv) {
      const label = blockedInv.verify_state === 'cancelled' ? '已作废' : '已红冲';
      throw new Error(`作废/红冲硬阻断：费用包内发票 ${blockedInv.invoice_no ?? blockedInv.id} 已被标记为「${label}」，禁止报销或记账`);
    }

    const mismatchCnt = Number(
      (
        handle.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM expense_batch_items ebi
             JOIN documents d ON d.id = ebi.document_id
             WHERE ebi.batch_id = ? AND COALESCE(d.title_mismatch, 0) = 1`,
          )
          .get(batch.id) as { cnt: bigint }
      ).cnt,
    );
    if (options.postImmediately && mismatchCnt > 0 && !params.acknowledgeTitleMismatch) {
      throw new Error(`该费用包包含 ${mismatchCnt} 张购买方抬头不符发票，须勾选「我知悉购买方抬头与本公司不符，仍确认入账」后才能提交`);
    }

    // Pre-validate period exists, is open, and entryDate falls inside [start_date, end_date]
    const periodRow = handle.db
      .prepare(`SELECT period, start_date, end_date, closed FROM accounting_periods WHERE period = ?`)
      .get(params.period) as
      | { period: string; start_date: string; end_date: string; closed: bigint }
      | undefined;
    if (!periodRow) {
      throw new Error(
        `当前账套尚未创建季度期间「${params.period}」，请先点击顶栏「设置」或执行 opcbot ensure-period 补建后再确认支出`,
      );
    }
    if (periodRow.closed === 1n) {
      throw new Error(`季度期间「${params.period}」已封存，不能再记入新支出，请改用未封存期间`);
    }
    if (params.entryDate < periodRow.start_date || params.entryDate > periodRow.end_date) {
      throw new Error(
        `日期 ${params.entryDate} 不在所选期间「${params.period}」（${periodRow.start_date} 至 ${periodRow.end_date}）内，请选择对应季度或调整日期`,
      );
    }

    const catLabel = batch.expense_category ? `[${batch.expense_category}] ` : '';
    const draft = createDraftEntryInTransaction(handle, {
      period: params.period,
      entryDate: params.entryDate,
      description: `费用包报销出账：${catLabel}${batch.title}（${batch.id}）`,
      sourceType: 'expense_batch',
      sourceId: batch.id,
      sourceEvent: 'reimbursed',
      partyId: batch.party_id,
      contractId: batch.contract_id,
      lines: [
        {
          accountCode: '6602',
          partyId: batch.party_id,
          amountCents: batch.total_inc_tax_cents,
          memo: `报销费用 ${catLabel}${batch.title}`,
        },
        {
          accountCode: creditCode,
          partyId: batch.party_id,
          amountCents: -batch.total_inc_tax_cents,
          memo: creditCode === '1002' ? '银行存款付款报销' : '应付报销款',
        },
      ],
      actorKind: 'human',
      actorId: confirmation.actorId,
    });

    const updBatch = handle.db
      .prepare(
        `UPDATE expense_batches
         SET status = 'reimbursed', reimbursed_at = ?, reimbursed_by = ?, erp_entry_id = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(now, confirmation.actorId, draft.entryId, batch.id);
    if (Number(updBatch.changes) !== 1) {
      throw new Error(`费用包状态更新冲突（${batch.id}），已整体回滚`);
    }

    handle.db
      .prepare(
        `UPDATE documents SET status = 'matched'
         WHERE id IN (SELECT document_id FROM expense_batch_items WHERE batch_id = ?)
           AND status != 'exception'
           AND (exception_reason IS NULL OR trim(exception_reason) = '')`,
      )
      .run(batch.id);

    writeAuditLog(handle, {
      eventType: 'expense_batch_reimbursed',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'expense_batch',
      targetId: batch.id,
      detail: {
        erpEntryId: draft.entryId,
        period: params.period,
        totalIncTaxYuan: formatCentsToYuan(batch.total_inc_tax_cents),
        oneClickReimbursePost: options.postImmediately,
        authContext: confirmation.authContext,
      },
    });

    if (options.postImmediately) {
      const postRes = handle.db
        .prepare(
          `UPDATE journal_entries
           SET status = 'posted',
               posted_at = ?,
               posted_by = ?,
               posted_auth_context = ?,
               posted_draft_version = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(now, confirmation.actorId, confirmation.authContext, draft.draftVersion, draft.entryId);
      if (Number(postRes.changes) !== 1) {
        throw new Error(`凭证直接过账失败（${draft.entryId}），已整体回滚`);
      }

      writeAuditLog(handle, {
        eventType: 'journal_entry_posted',
        actorKind: 'human',
        actorId: confirmation.actorId,
        targetType: 'journal_entry',
        targetId: draft.entryId,
        detail: {
          period: params.period,
          sourceBatchId: batch.id,
          oneClickReimbursePost: true,
          acknowledgedTitleMismatch: mismatchCnt > 0,
          authContext: confirmation.authContext,
        },
      });
    }

    return {
      batchId: batch.id,
      erpEntryId: draft.entryId,
      erpDraftVersion: draft.draftVersion.toString(),
      postedAt: now,
      postedBy: confirmation.actorId,
    };
  });
}

/**
 * HUMAN-ONLY confirmation: marks a draft expense batch as `reimbursed`
 * and pushes an ERP DRAFT journal entry (`借 6602 管理费用 / 贷 1002 银行存款`)
 * which still awaits explicit human posting in the ERP tab.
 */
export function reimburseExpenseBatchHuman(
  handle: BookHandle,
  params: {
    batchId: string;
    period: string;
    entryDate: string;
    creditAccountCode?: '1002' | '2202';
  },
  confirmation: HumanConfirmationToken,
): { batchId: string; erpEntryId: string; erpDraftVersion: string } {
  const out = reimburseExpenseBatchCore(handle, params, confirmation, { postImmediately: false });
  return {
    batchId: out.batchId,
    erpEntryId: out.erpEntryId,
    erpDraftVersion: out.erpDraftVersion,
  };
}

/**
 * OPC 1-CLICK SIMPLIFICATION: Human-only confirm reimbursed AND immediately post ERP entry
 * atomically in a SINGLE `BEGIN IMMEDIATE` transaction — zero partial-state risk!
 */
export function reimburseAndPostExpenseBatchHuman(
  handle: BookHandle,
  params: {
    batchId: string;
    period: string;
    entryDate: string;
    creditAccountCode?: '1002' | '2202';
    acknowledgeTitleMismatch?: boolean;
  },
  confirmation: HumanConfirmationToken,
): { batchId: string; erpEntryId: string; postedAt: string; postedBy: string } {
  const out = reimburseExpenseBatchCore(handle, params, confirmation, { postImmediately: true });
  return {
    batchId: out.batchId,
    erpEntryId: out.erpEntryId,
    postedAt: out.postedAt,
    postedBy: out.postedBy,
  };
}

/**
 * Human-only removal of an isolated exception/malformed invoice placeholder (never touches matched/valid invoices).
 * Also cleans up orphaned damaged XML artifact/staging files from the data directory.
 */
export function removeExceptionDocumentHuman(
  handle: BookHandle,
  documentId: string,
  confirmation: HumanConfirmationToken,
): { removedFiles: number } {
  assertHumanConfirmation(confirmation);
  const filesToDelete: string[] = [];

  withWriteTransaction(handle.db, () => {
    const d = handle.db
      .prepare(`SELECT id, status, dedup_namespace, dedup_key, invoice_no FROM documents WHERE id = ?`)
      .get(documentId) as
      | { id: string; status: string; dedup_namespace: string; dedup_key: string; invoice_no: string | null }
      | undefined;
    if (!d) throw new Error('未找到该异常记录');
    if (d.status !== 'exception' && d.dedup_namespace !== 'parse_exception' && d.dedup_namespace !== 'conflict_exception') {
      throw new Error('只能移出处于异常隔离队列的坏票或冲突票据，严禁删除正常票据');
    }
    const inBatch = handle.db
      .prepare(`SELECT batch_id FROM expense_batch_items WHERE document_id = ?`)
      .get(documentId) as { batch_id: string } | undefined;
    if (inBatch) {
      throw new Error('该记录已关联费用包，请先在费用包中处理');
    }

    const arts = handle.db
      .prepare(`SELECT stored_rel_path FROM document_artifacts WHERE document_id = ?`)
      .all(documentId) as Array<{ stored_rel_path: string }>;
    for (const a of arts) {
      const refCnt = Number(
        (
          handle.db
            .prepare(`SELECT COUNT(*) AS c FROM document_artifacts WHERE stored_rel_path = ? AND document_id != ?`)
            .get(a.stored_rel_path, documentId) as { c: bigint }
        ).c,
      );
      if (refCnt === 0) filesToDelete.push(a.stored_rel_path);
    }

    // Also remove orphaned controlled_imports staging file if dedicated to this exception record
    const colonIdx = d.dedup_key.indexOf(':');
    if (
      (d.dedup_namespace === 'parse_exception' || d.dedup_namespace === 'conflict_exception') &&
      colonIdx > 0
    ) {
      const impId = d.dedup_key.slice(0, colonIdx);
      const impRow = handle.db
        .prepare(`SELECT id, stored_rel_path, sha256 FROM controlled_imports WHERE id = ? AND status = 'exception'`)
        .get(impId) as { id: string; stored_rel_path: string; sha256: string } | undefined;
      if (impRow) {
        const otherShaCnt = Number(
          (
            handle.db
              .prepare(`SELECT COUNT(*) AS c FROM document_artifacts WHERE sha256 = ? AND document_id != ?`)
              .get(impRow.sha256, documentId) as { c: bigint }
          ).c,
        );
        if (otherShaCnt === 0) {
          filesToDelete.push(impRow.stored_rel_path);
          handle.db.prepare(`DELETE FROM controlled_imports WHERE id = ? AND status = 'exception'`).run(impRow.id);
        }
      }
    }

    handle.db.prepare(`DELETE FROM document_lines WHERE document_id = ?`).run(documentId);
    handle.db.prepare(`DELETE FROM document_artifacts WHERE document_id = ?`).run(documentId);
    handle.db.prepare(`DELETE FROM documents WHERE id = ?`).run(documentId);
    writeAuditLog(handle, {
      eventType: 'exception_document_removed',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'document',
      targetId: documentId,
      detail: { invoiceNo: d.invoice_no, namespace: d.dedup_namespace, cleanedFileCount: filesToDelete.length },
    });
  });

  let removedFiles = 0;
  for (const rel of new Set(filesToDelete)) {
    try {
      const full = resolveSafeSubpath(handle.dataDir, rel);
      if (existsSync(full)) {
        unlinkSync(full);
        removedFiles += 1;
      }
    } catch {
      // Non-fatal: DB cleanup already succeeded safely
    }
  }
  return { removedFiles };
}

/**
 * HUMAN-ONLY void of an un-reimbursed draft expense batch, releasing its invoices.
 */
export function voidExpenseBatchHuman(
  handle: BookHandle,
  batchId: string,
  confirmation: HumanConfirmationToken,
): void {
  assertHumanConfirmation(confirmation);
  withWriteTransaction(handle.db, () => {
    const b = handle.db
      .prepare(`SELECT status, total_inc_tax_cents, title FROM expense_batches WHERE id = ?`)
      .get(batchId) as { status: string; total_inc_tax_cents: bigint; title: string } | undefined;
    if (!b) throw new Error(`expense batch not found: ${batchId}`);
    if (b.status !== 'draft') throw new Error(`cannot void ${b.status} expense batch`);
    handle.db.prepare(`DELETE FROM expense_batch_items WHERE batch_id = ?`).run(batchId);
    handle.db.prepare(`UPDATE expense_batches SET status = 'voided' WHERE id = ?`).run(batchId);
    writeAuditLog(handle, {
      eventType: 'expense_batch_voided',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'expense_batch',
      targetId: batchId,
      detail: { title: b.title, totalIncTaxYuan: formatCentsToYuan(b.total_inc_tax_cents) },
    });
  });
}
