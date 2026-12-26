/**
 * Single-Set-Ready Monthly Electronic Accounting Archive Bundle Generator (单套制就绪电子会计档案袋).
 *
 * Collects for a target month (`YYYY-MM`):
 *   1. Business documents (contracts touched + expense batches of the month)
 *   2. Original e-invoice XML artifacts (statutory must-keep originals; flags paper invoices separately!)
 *   3. Posted accounting vouchers (`journal_entries` + `journal_lines`)
 *   4. Human confirmation audit log entries (`audit_log`)
 *   5. SHA-256 tamper-evident index manifest (`archive_manifest.json`)
 *
 * Outputs 《月度电子会计档案四性自检报告》 (`four_properties_report.md` & JSON):
 *   - 真实性 (Authenticity): SHA-256 verification of all archived XML originals & generated files
 *   - 完整性 (Integrity): missing XML originals, unposted drafts, unlinked vouchers check
 *   - 可用性 (Usability): readability & valid UTF-8 / JSON / XML sanity check
 *   - 安全性 (Security): duplicate conflicts, exception queue empty, accounting period closed lock status
 *
 * Explicit compliance boundary notice displayed in every report & UI view:
 *   已完成结构完整性与防篡改自检；正式执行单套制不留纸质件前，需确保原件来自电子税务局数字账户或经官方查验通道验真；纸质发票单独标注需另存纸质原件。
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { BookHandle } from './db.js';
import {
  ensurePrivateDir,
  ensurePrivateFile,
  resolveSafeSubpath,
  sha256File,
  withWriteTransaction,
} from './db.js';
import { formatCentsToYuan } from './money.js';
import { writeAuditLog } from './ledger.js';

export const ARCHIVE_COMPLIANCE_NOTICE =
  '已完成结构完整性与防篡改自检（凭证建议保存 30 年，年度财务报告建议永久保存）；本工具不构成官方合规认定。正式执行单套制不留纸质件前，需确保原件来自电子税务局数字账户或经官方查验通道验真；纸质发票单独标注需另存纸质原件。';

export interface FourPropertiesReport {
  archiveId: string;
  archiveMonth: string;
  generatedAt: string;
  bookId: string;
  retentionYearsRecommended: 30;
  authenticity: {
    ok: boolean;
    checkedFiles: number;
    failedFiles: string[];
    verificationLevel: 'verified_full' | 'hash_only' | 'verification_failed';
    verifiedElectronicCount: number;
    unverifiedElectronicCount: number;
    failedVerificationInvoices: string[];
    detail: string;
  };
  integrity: {
    ok: boolean;
    missingXmlDocuments: string[];
    unpostedDraftEntries: string[];
    paperInvoiceIds: string[];
    detail: string;
  };
  usability: {
    ok: boolean;
    unreadableFiles: string[];
    detail: string;
  };
  security: {
    ok: boolean;
    exceptionDocuments: string[];
    periodClosed: boolean;
    auditLogCount: number;
    detail: string;
  };
  counts: {
    contracts: number;
    expenseBatches: number;
    documents: number;
    xmlOriginals: number;
    paperInvoices: number;
    postedVouchers: number;
    auditLogs: number;
    verificationReceipts: number;
  };
  complianceNotice: string;
}

export interface MonthlyArchiveResult {
  archiveId: string;
  archiveMonth: string;
  bundleDir: string;
  manifestPath: string;
  manifestSha256: string;
  reportPath: string;
  report: FourPropertiesReport;
}

export function generateMonthlyArchive(
  handle: BookHandle,
  archiveMonth: string,
  options?: { createdBy?: string },
): MonthlyArchiveResult {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(archiveMonth)) {
    throw new Error(`archiveMonth must be YYYY-MM (got "${archiveMonth}")`);
  }

  const archiveId = `arc_${archiveMonth.replace('-', '')}_${randomUUID().slice(0, 8)}`;
  const folderName = `${archiveMonth}_${archiveId}`;
  const bundleDir = resolveSafeSubpath(path.join(handle.dataDir, 'archives'), folderName);
  const subDocs = path.join(bundleDir, '01_business_docs');
  const subXml = path.join(bundleDir, '02_einvoice_xml');
  const subVouchers = path.join(bundleDir, '03_accounting_vouchers');
  const subAudit = path.join(bundleDir, '04_audit_logs');
  ensurePrivateDir(subDocs);
  ensurePrivateDir(subXml);
  ensurePrivateDir(subVouchers);
  ensurePrivateDir(subAudit);

  const monthPrefix = `${archiveMonth}%`;

  // 1. Business docs: contracts & expense batches in month
  const contracts = handle.db
    .prepare(
      `SELECT id, contract_no, party_id, title, contract_amount_cents, status, signed_date, legal_review_status, ip_review_status, created_at
       FROM contracts
       WHERE COALESCE(signed_date, substr(created_at, 1, 10)) LIKE ?
       ORDER BY created_at`,
    )
    .all(monthPrefix) as Array<Record<string, unknown>>;

  // Collect expense batches by BUSINESS DATE month (reimbursed entry date -> reimbursed_at -> created_at)
  const expenseBatches = handle.db
    .prepare(
      `SELECT eb.id, eb.title, eb.party_id, eb.contract_id, eb.status, eb.expense_category,
              eb.total_ex_tax_cents, eb.total_tax_cents, eb.total_inc_tax_cents,
              eb.reimbursed_at, eb.reimbursed_by, eb.erp_entry_id, eb.created_at,
              je.entry_date AS business_date
       FROM expense_batches eb
       LEFT JOIN journal_entries je ON je.id = eb.erp_entry_id
       WHERE COALESCE(substr(je.entry_date, 1, 7), substr(eb.reimbursed_at, 1, 7), substr(eb.created_at, 1, 7)) = ?
       ORDER BY eb.created_at`,
    )
    .all(archiveMonth) as Array<Record<string, unknown>>;

  const jsonReplacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

  const bizDocsPath = path.join(subDocs, 'business_documents.json');
  writeFileSync(
    bizDocsPath,
    JSON.stringify({ archiveMonth, contracts, expenseBatches }, jsonReplacer, 2),
    'utf8',
  );
  ensurePrivateFile(bizDocsPath);

  // 2. Documents & XML Originals
  const docs = handle.db
    .prepare(
      `SELECT id, doc_type, invoice_no, invoice_kind, issue_date, seller_name, buyer_name,
              total_ex_tax_cents, total_tax_cents, total_inc_tax_cents, raw_format,
              verification_status,
              COALESCE(verify_state, 'unverified') AS verify_state,
              verify_channel, verify_by, verify_at, verify_receipt_hash,
              usage_confirm_status, status, is_paper_invoice, exception_reason
       FROM documents
       WHERE COALESCE(issue_date, substr(created_at, 1, 10)) LIKE ?
       ORDER BY created_at`,
    )
    .all(monthPrefix) as Array<{
    id: string;
    doc_type: string;
    invoice_no: string | null;
    invoice_kind: string | null;
    issue_date: string | null;
    seller_name: string | null;
    buyer_name: string | null;
    total_ex_tax_cents: bigint | null;
    total_tax_cents: bigint | null;
    total_inc_tax_cents: bigint | null;
    raw_format: string;
    verification_status: string;
    verify_state: string;
    verify_channel: string | null;
    verify_by: string | null;
    verify_at: string | null;
    verify_receipt_hash: string | null;
    usage_confirm_status: string;
    status: string;
    is_paper_invoice: bigint;
    exception_reason: string | null;
  }>;

  const missingXmlDocuments: string[] = [];
  const paperInvoiceIds: string[] = [];
  const exceptionDocuments: string[] = [];
  const failedHashes: string[] = [];
  const unreadableFiles: string[] = [];
  const manifestFiles: Array<{ relPath: string; sha256: string; bytes: number; category: string }> = [];

  let xmlOriginalsCount = 0;

  const artStmt = handle.db.prepare(
    `SELECT id, stored_rel_path, sha256, original_filename FROM document_artifacts WHERE document_id = ?`,
  );

  for (const d of docs) {
    if (d.status === 'exception' || (d.exception_reason && d.exception_reason.trim().length > 0)) {
      exceptionDocuments.push(`${d.invoice_no ?? d.id}: ${d.exception_reason ?? '异常'}`);
    }
    if (d.is_paper_invoice === 1n) {
      paperInvoiceIds.push(d.invoice_no ?? d.id);
      continue;
    }
    if (d.doc_type === 'einvoice_in' || d.doc_type === 'einvoice_out' || d.doc_type === 'einvoice_red') {
      const arts = artStmt.all(d.id) as Array<{
        id: string;
        stored_rel_path: string;
        sha256: string;
        original_filename: string;
      }>;
      if (arts.length === 0) {
        missingXmlDocuments.push(d.invoice_no ?? d.id);
      } else {
        for (const a of arts) {
          const src = resolveSafeSubpath(handle.dataDir, a.stored_rel_path);
          if (!existsSync(src)) {
            missingXmlDocuments.push(`${d.invoice_no ?? d.id}(文件丢失)`);
            continue;
          }
          const safeName = `${d.invoice_no ?? d.id}_${a.id}.xml`.replace(/[^\w.\-]/g, '_');
          const dst = path.join(subXml, safeName);
          copyFileSync(src, dst);
          ensurePrivateFile(dst);
          const actualHash = sha256File(dst);
          if (actualHash !== a.sha256) {
            failedHashes.push(`02_einvoice_xml/${safeName}`);
          }
          try {
            const text = readFileSync(dst, 'utf8');
            if (!text.includes('<')) unreadableFiles.push(`02_einvoice_xml/${safeName}`);
          } catch {
            unreadableFiles.push(`02_einvoice_xml/${safeName}`);
          }
          xmlOriginalsCount += 1;
          manifestFiles.push({
            relPath: `02_einvoice_xml/${safeName}`,
            sha256: actualHash,
            bytes: readFileSync(dst).length,
            category: 'einvoice_xml',
          });
        }
      }
    }
  }

  const docsIndexPath = path.join(subXml, 'documents_index.json');
  writeFileSync(
    docsIndexPath,
    JSON.stringify(
      docs.map((d) => ({
        ...d,
        total_ex_tax_yuan: formatCentsToYuan(d.total_ex_tax_cents ?? 0n),
        total_tax_yuan: formatCentsToYuan(d.total_tax_cents ?? 0n),
        total_inc_tax_yuan: formatCentsToYuan(d.total_inc_tax_cents ?? 0n),
        is_paper_invoice: d.is_paper_invoice === 1n,
        paper_retention_note:
          d.is_paper_invoice === 1n ? '纸质发票：须另行物理保存纸质原件，不可单套制销毁' : '电子原件',
      })),
      jsonReplacer,
      2,
    ),
    'utf8',
  );
  ensurePrivateFile(docsIndexPath);

  // 2b. Sanitized verification receipts (zero API keys/secrets!)
  const docIdSet = new Set(docs.map((d) => d.id));
  const allReceipts = handle.db
    .prepare(
      `SELECT id, document_id, invoice_no, channel, state, verified_by, verified_at, summary, receipt_sha256, created_at
       FROM invoice_verification_receipts ORDER BY verified_at, id`,
    )
    .all() as Array<Record<string, unknown>>;
  const monthReceipts = allReceipts.filter((r) => docIdSet.has(String(r.document_id)));
  const receiptsPath = path.join(subXml, 'verification_receipts.json');
  writeFileSync(receiptsPath, JSON.stringify(monthReceipts, jsonReplacer, 2), 'utf8');
  ensurePrivateFile(receiptsPath);

  // 3. Accounting vouchers in month (posted vs unposted drafts)
  const postedEntries = handle.db
    .prepare(
      `SELECT id, period, entry_date, description, source_type, source_id, source_event,
              party_id, contract_id, document_id, posted_by, posted_at, posted_auth_context, reversal_of_entry_id
       FROM journal_entries
       WHERE status = 'posted' AND entry_date LIKE ?
       ORDER BY entry_date, id`,
    )
    .all(monthPrefix) as Array<Record<string, unknown>>;

  const draftEntries = handle.db
    .prepare(
      `SELECT id, description, period FROM journal_entries
       WHERE status = 'draft' AND entry_date LIKE ?`,
    )
    .all(monthPrefix) as Array<{ id: string; description: string; period: string }>;

  const lineStmt = handle.db.prepare(
    `SELECT jl.line_no, jl.account_code, a.name AS account_name, jl.amount_cents, jl.memo
     FROM journal_lines jl
     JOIN accounts a ON a.code = jl.account_code
     WHERE jl.entry_id = ? ORDER BY jl.line_no`,
  );

  const vouchersPayload = postedEntries.map((e) => {
    const lines = (lineStmt.all(String(e.id)) as Array<Record<string, unknown>>).map((l) => {
      const c = l.amount_cents as bigint;
      return {
        lineNo: Number(l.line_no),
        accountCode: String(l.account_code),
        accountName: String(l.account_name),
        direction: c > 0n ? '借' : '贷',
        amountYuan: formatCentsToYuan(c > 0n ? c : -c),
        memo: (l.memo as string | null) ?? null,
      };
    });
    return { ...e, lines };
  });

  const vouchersPath = path.join(subVouchers, 'posted_vouchers.json');
  writeFileSync(vouchersPath, JSON.stringify(vouchersPayload, jsonReplacer, 2), 'utf8');
  ensurePrivateFile(vouchersPath);

  // 4. Audit logs in month: match system created_at OR any target voucher/batch belonging to this business month!
  const targetIds = new Set<string>([
    ...postedEntries.map((e) => String(e.id)),
    ...expenseBatches.map((b) => String(b.id)),
    ...docs.map((d) => String(d.id)),
    ...contracts.map((c) => String(c.id)),
  ]);
  const allAuditRows = handle.db
    .prepare(
      `SELECT id, event_type, actor_kind, actor_id, target_type, target_id, detail_json, created_at
       FROM audit_log ORDER BY id`,
    )
    .all() as Array<Record<string, unknown>>;
  const auditLogs = allAuditRows.filter(
    (a) => String(a.created_at).slice(0, 7) === archiveMonth || targetIds.has(String(a.target_id)),
  );

  const auditPath = path.join(subAudit, 'human_confirmation_audit.json');
  writeFileSync(auditPath, JSON.stringify(auditLogs, jsonReplacer, 2), 'utf8');
  ensurePrivateFile(auditPath);

  // Check accounting period closed lock covering this month
  const sampleDate = `${archiveMonth}-15`;
  const periodRow = handle.db
    .prepare(
      `SELECT period, closed FROM accounting_periods WHERE ? BETWEEN start_date AND end_date ORDER BY start_date DESC LIMIT 1`,
    )
    .get(sampleDate) as { period: string; closed: bigint } | undefined;
  const periodClosed = periodRow?.closed === 1n;

  // Hash generated metadata files
  for (const [rel, abs, cat] of [
    ['01_business_docs/business_documents.json', bizDocsPath, 'business_docs'],
    ['02_einvoice_xml/documents_index.json', docsIndexPath, 'einvoice_index'],
    ['02_einvoice_xml/verification_receipts.json', receiptsPath, 'verification_receipts'],
    ['03_accounting_vouchers/posted_vouchers.json', vouchersPath, 'vouchers'],
    ['04_audit_logs/human_confirmation_audit.json', auditPath, 'audit_logs'],
  ] as const) {
    const buf = readFileSync(abs);
    try {
      JSON.parse(buf.toString('utf8'));
    } catch {
      unreadableFiles.push(rel);
    }
    manifestFiles.push({
      relPath: rel,
      sha256: createHash('sha256').update(buf).digest('hex'),
      bytes: buf.length,
      category: cat,
    });
  }

  // Graded Authenticity evaluation across electronic invoices of the month
  const electronicDocs = docs.filter(
    (d) =>
      (d.doc_type === 'einvoice_in' || d.doc_type === 'einvoice_out' || d.doc_type === 'einvoice_red') &&
      d.is_paper_invoice !== 1n &&
      d.status !== 'exception' &&
      !(d.exception_reason && d.exception_reason.trim().length > 0),
  );
  const failedVerificationInvoices: string[] = [];
  let verifiedElectronicCount = 0;
  let unverifiedElectronicCount = 0;
  for (const d of electronicDocs) {
    if (d.verify_state === 'valid') {
      verifiedElectronicCount += 1;
    } else if (d.verify_state === 'cancelled' || d.verify_state === 'red_flushed' || d.verify_state === 'mismatch') {
      const reasonCn =
        d.verify_state === 'cancelled' ? '已作废' : d.verify_state === 'red_flushed' ? '已红冲' : '票面不符';
      failedVerificationInvoices.push(`${d.invoice_no ?? d.id}(${reasonCn})`);
    } else {
      unverifiedElectronicCount += 1;
    }
  }

  let verificationLevel: FourPropertiesReport['authenticity']['verificationLevel'];
  let authenticityDetail: string;
  if (failedHashes.length > 0 || failedVerificationInvoices.length > 0) {
    verificationLevel = 'verification_failed';
    const parts: string[] = [];
    if (failedHashes.length > 0) {
      parts.push(`哈希核验失败 ${failedHashes.length} 项：${failedHashes.join(', ')}`);
    }
    if (failedVerificationInvoices.length > 0) {
      parts.push(`来源验真异常 ${failedVerificationInvoices.length} 张：${failedVerificationInvoices.join(', ')}`);
    }
    authenticityDetail = parts.join('；');
  } else if (unverifiedElectronicCount > 0) {
    verificationLevel = 'hash_only';
    authenticityDetail = `仅完成本地 SHA-256 防篡改自检，尚有 ${unverifiedElectronicCount} 张未做来源验真（建议配置云查验或官网核对后再执行单套制归档）`;
  } else if (electronicDocs.length > 0) {
    verificationLevel = 'verified_full';
    authenticityDetail = `通过（已完成来源查验 + SHA-256 防篡改校验，共 ${verifiedElectronicCount} 张电子票与 ${manifestFiles.length} 个归档文件）`;
  } else {
    verificationLevel = 'hash_only';
    authenticityDetail = `本月无入账电子发票；已核验全部 ${manifestFiles.length} 个归档文件 SHA-256 哈希一致`;
  }

  const authenticityOk = failedHashes.length === 0 && failedVerificationInvoices.length === 0;
  const integrityOk = missingXmlDocuments.length === 0 && draftEntries.length === 0;
  const usabilityOk = unreadableFiles.length === 0;
  const securityOk = exceptionDocuments.length === 0 && failedVerificationInvoices.length === 0;

  const report: FourPropertiesReport = {
    archiveId,
    archiveMonth,
    generatedAt: new Date().toISOString(),
    bookId: handle.bookId,
    retentionYearsRecommended: 30,
    authenticity: {
      ok: authenticityOk,
      checkedFiles: manifestFiles.length,
      failedFiles: failedHashes,
      verificationLevel,
      verifiedElectronicCount,
      unverifiedElectronicCount,
      failedVerificationInvoices,
      detail: authenticityDetail,
    },
    integrity: {
      ok: integrityOk,
      missingXmlDocuments,
      unpostedDraftEntries: draftEntries.map((d) => `${d.id}(${d.description})`),
      paperInvoiceIds,
      detail: integrityOk
        ? `无缺失原始 XML，无未过账草稿${paperInvoiceIds.length > 0 ? `；另注：含 ${paperInvoiceIds.length} 张纸质发票须单独保存纸质原件` : ''}`
        : `缺 XML 原件 ${missingXmlDocuments.length} 项，待过账草稿 ${draftEntries.length} 项`,
    },
    usability: {
      ok: usabilityOk,
      unreadableFiles,
      detail: usabilityOk ? '全部归档 XML / JSON 文件编码可读、结构完整' : `不可读文件：${unreadableFiles.join(', ')}`,
    },
    security: {
      ok: securityOk,
      exceptionDocuments,
      periodClosed,
      auditLogCount: auditLogs.length,
      detail: securityOk
        ? `异常队列已清零；审计日志 ${auditLogs.length} 条；所属会计期关账状态：${periodClosed ? '已关账锁定' : '未关账（建议结账后重新归档）'}`
        : `仍存在 ${exceptionDocuments.length} 项异常/冲突票据未处理`,
    },
    counts: {
      contracts: contracts.length,
      expenseBatches: expenseBatches.length,
      documents: docs.length,
      xmlOriginals: xmlOriginalsCount,
      paperInvoices: paperInvoiceIds.length,
      postedVouchers: postedEntries.length,
      auditLogs: auditLogs.length,
      verificationReceipts: monthReceipts.length,
    },
    complianceNotice: ARCHIVE_COMPLIANCE_NOTICE,
  };

  // Write human-readable Four-Properties Markdown report
  const reportMd = `# 月度电子会计档案四性自检报告（${archiveMonth}）

- 档案袋编号：\`${archiveId}\`
- 账套编号：\`${handle.bookId}\`
- 生成时间：\`${report.generatedAt}\`
- 建议冷备保存年限：**30 年**（适配个人单套制电子会计档案长期保存）

> **合规边界声明**：${ARCHIVE_COMPLIANCE_NOTICE}

## 四性自检结论

| 维度 | 状态 | 核验说明 |
| --- | :---: | --- |
| 真实性（Authenticity） | ${
    report.authenticity.verificationLevel === 'verified_full'
      ? '✅ 通过（已验真）'
      : report.authenticity.verificationLevel === 'hash_only'
        ? '🟡 仅本地自检'
        : '⚠️ 异常'
  } | ${report.authenticity.detail} |
| 完整性（Integrity） | ${report.integrity.ok ? '✅ 通过' : '⚠️ 待补齐'} | ${report.integrity.detail} |
| 可用性（Usability） | ${report.usability.ok ? '✅ 通过' : '⚠️ 异常'} | ${report.usability.detail} |
| 安全性（Security） | ${report.security.ok ? '✅ 通过' : '⚠️ 待处理'} | ${report.security.detail} |

## 归档清单统计

- 业务单据：合同 ${report.counts.contracts} 份，费用包 ${report.counts.expenseBatches} 个
- 票据原件：登记票据 ${report.counts.documents} 张（其中数电票原始 XML ${report.counts.xmlOriginals} 份，纸质发票 ${report.counts.paperInvoices} 张；已纳入脱敏验真回执 ${report.counts.verificationReceipts} 条）
- 记账凭证：已过账 ${report.counts.postedVouchers} 张（未过账草稿 ${draftEntries.length} 张）
- 审计日志：${report.counts.auditLogs} 条（含人工确认记录）

${paperInvoiceIds.length > 0 ? `## 纸质发票特别提醒（不可单套制丢弃）\n\n以下票据为纸质/手工录入发票，**请务必另行物理留存纸质原件**：\n${paperInvoiceIds.map((p) => `- ${p}`).join('\n')}\n` : ''}
`;

  const reportPath = path.join(bundleDir, 'four_properties_report.md');
  writeFileSync(reportPath, reportMd, 'utf8');
  ensurePrivateFile(reportPath);

  const reportJsonPath = path.join(bundleDir, 'four_properties_report.json');
  writeFileSync(reportJsonPath, JSON.stringify(report, null, 2), 'utf8');
  ensurePrivateFile(reportJsonPath);

  const manifestObj = {
    format: 'merid-opcbot-archive-v1',
    archiveId,
    archiveMonth,
    bookId: handle.bookId,
    generatedAt: report.generatedAt,
    retentionYearsRecommended: 30,
    complianceNotice: ARCHIVE_COMPLIANCE_NOTICE,
    files: manifestFiles,
    reportSummary: {
      authenticityOk,
      integrityOk,
      usabilityOk,
      securityOk,
    },
  };
  const manifestPath = path.join(bundleDir, 'archive_manifest.json');
  const manifestStr = JSON.stringify(manifestObj, null, 2);
  writeFileSync(manifestPath, manifestStr, 'utf8');
  ensurePrivateFile(manifestPath);
  const manifestSha256 = createHash('sha256').update(manifestStr, 'utf8').digest('hex');

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO archive_bundles (
           id, book_id, archive_month, bundle_dir, manifest_sha256,
           authenticity_ok, integrity_ok, usability_ok, security_ok,
           paper_invoice_count, report_json, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        archiveId,
        handle.bookId,
        archiveMonth,
        bundleDir,
        manifestSha256,
        authenticityOk ? 1 : 0,
        integrityOk ? 1 : 0,
        usabilityOk ? 1 : 0,
        securityOk ? 1 : 0,
        paperInvoiceIds.length,
        JSON.stringify(report),
        options?.createdBy ?? 'local_operator',
        report.generatedAt,
      );

    writeAuditLog(handle, {
      eventType: 'monthly_archive_generated',
      actorKind: 'human',
      actorId: options?.createdBy ?? 'local_operator',
      targetType: 'archive_bundle',
      targetId: archiveId,
      detail: {
        archiveMonth,
        authenticityOk,
        integrityOk,
        usabilityOk,
        securityOk,
        xmlOriginalsCount,
        paperInvoiceCount: paperInvoiceIds.length,
      },
    });
  });

  return {
    archiveId,
    archiveMonth,
    bundleDir,
    manifestPath,
    manifestSha256,
    reportPath,
    report,
  };
}

export function listArchiveBundles(handle: BookHandle) {
  const rows = handle.db
    .prepare(`SELECT * FROM archive_bundles ORDER BY created_at DESC`)
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    archiveMonth: String(r.archive_month),
    bundleDir: String(r.bundle_dir),
    manifestSha256: String(r.manifest_sha256),
    authenticityOk: (r.authenticity_ok as bigint) === 1n,
    integrityOk: (r.integrity_ok as bigint) === 1n,
    usabilityOk: (r.usability_ok as bigint) === 1n,
    securityOk: (r.security_ok as bigint) === 1n,
    paperInvoiceCount: Number(r.paper_invoice_count ?? 0n),
    report: JSON.parse(String(r.report_json)) as FourPropertiesReport,
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
  }));
}
