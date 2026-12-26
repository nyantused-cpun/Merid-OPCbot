/**
 * Safe local handover pack exporter & round-trip ledger manifest.
 *
 * Security invariants:
 *   - CSV formula injection neutralization (neutralizes leading =, +, -, @, \t, \r).
 *   - Zero external sending / zero telemetry / zero auto-ticket dispatch.
 *   - Clearly separates local handover pack from legally compliant electronic archiving (财会〔2020〕6 号).
 */

import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BookHandle } from './db.js';
import { ensurePrivateDir, ensurePrivateFile, resolveSafeSubpath, sha256File } from './db.js';
import { formatCentsToYuan } from './money.js';
import { getFourNumbersSummary, ledgerCoverageCheck, writeAuditLog } from './ledger.js';

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/**
 * Escapes an untrusted CSV cell to prevent spreadsheet formula injection (CWE-1236)
 * and conforms to RFC 4180 quoting.
 */
export function escapeCsvTextCell(value: string): string {
  const sanitized = FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
  const escaped = sanitized.replaceAll('"', '""');
  return `"${escaped}"`;
}

/**
 * Formats a strictly numeric decimal string cell (e.g. "106000.00" or "-40000.00").
 * Rejects any non-numeric input so formulas can never sneak into numeric columns.
 */
export function escapeCsvAmountCell(yuanDecimal: string): string {
  if (!/^-?\d+\.\d{2}$/.test(yuanDecimal)) {
    return escapeCsvTextCell(yuanDecimal);
  }
  return `"${yuanDecimal}"`;
}

export interface HandoverPackResult {
  exportDir: string;
  csvFiles: string[];
  manifestPath: string;
  originalFilesCopied: number;
  disclaimer: string;
}

/**
 * Exports a local, formula-safe CSV handover pack + SHA-256 original-file manifest
 * for the user to manually hand over to a licensed accounting firm / advisor.
 */
export function exportLocalHandoverPack(
  handle: BookHandle,
  options?: { outDirName?: string },
): HandoverPackResult {
  const folderName = (options?.outDirName ?? `handover_${new Date().toISOString().replaceAll(/[:.]/g, '-')}`).replace(
    /[^a-zA-Z0-9_-]/g,
    '_',
  );
  const exportDir = resolveSafeSubpath(path.join(handle.dataDir, 'exports'), folderName);
  ensurePrivateDir(exportDir);

  const originalsDir = path.join(exportDir, 'originals');
  ensurePrivateDir(originalsDir);

  // 1. Summary CSV (four separated numbers)
  const summary = getFourNumbersSummary(handle);
  const summaryCsvLines = [
    ['指标', '金额_CNY', '口径说明'].map(escapeCsvTextCell).join(','),
    [escapeCsvTextCell('CRM合同金额'), escapeCsvAmountCell(summary.contractAmountYuan), escapeCsvTextCell('非终止合同签约总额（不等同应收或开票）')].join(','),
    [escapeCsvTextCell('剩余应收'), escapeCsvAmountCell(summary.outstandingReceivableYuan), escapeCsvTextCell('已过账应收借方扣除净核销额（绝不为负）')].join(','),
    [escapeCsvTextCell('未分配回款(预收/超额)'), escapeCsvAmountCell(summary.unallocatedReceiptYuan), escapeCsvTextCell('已收款中尚未核销至具体应收项的余额')].join(','),
    [escapeCsvTextCell('已开票票面合计'), escapeCsvAmountCell(summary.invoicedTotalYuan), escapeCsvTextCell('非异常销项数电票价税合计扣红票（不直接等于收入）')].join(','),
    [escapeCsvTextCell('已收款资金到账'), escapeCsvAmountCell(summary.collectedCashYuan), escapeCsvTextCell('已过账回款凭证金额')].join(','),
    [escapeCsvTextCell('已确认不含税收入'), escapeCsvAmountCell(summary.revenueExTaxYuan), escapeCsvTextCell('已过账收入科目贷方合计')].join(','),
    [escapeCsvTextCell('已记录销项/应交税额'), escapeCsvAmountCell(summary.outputTaxYuan), escapeCsvTextCell('已过账 2221.01 贷方合计')].join(','),
  ];
  const summaryCsvPath = path.join(exportDir, '01_four_numbers_summary.csv');
  writeFileSync(summaryCsvPath, '\uFEFF' + summaryCsvLines.join('\r\n') + '\r\n', 'utf8');
  ensurePrivateFile(summaryCsvPath);

  // 2. Journal lines CSV (posted entries)
  const jlRows = handle.db
    .prepare(
      `SELECT je.id AS entry_id, je.period, je.entry_date, je.description, je.source_type, je.source_id, je.source_event,
              je.posted_by, je.reversal_of_entry_id, jl.line_no, jl.account_code, a.name AS account_name,
              jl.amount_cents, jl.currency, COALESCE(jl.memo, '') AS memo
       FROM journal_entries je
       JOIN journal_lines jl ON jl.entry_id = je.id
       JOIN accounts a ON a.code = jl.account_code
       WHERE je.status = 'posted'
       ORDER BY je.period, je.entry_date, je.id, jl.line_no`,
    )
    .all() as Array<{
    entry_id: string;
    period: string;
    entry_date: string;
    description: string;
    source_type: string;
    source_id: string;
    source_event: string;
    posted_by: string;
    reversal_of_entry_id: string | null;
    line_no: bigint;
    account_code: string;
    account_name: string;
    amount_cents: bigint;
    currency: string;
    memo: string;
  }>;

  const journalCsvLines = [
    ['凭证ID', '会计期', '日期', '行号', '科目代码', '科目名称', '借贷方向', '金额_CNY', '币种', '摘要', '来源三元组', '过账人', '冲正原凭证ID']
      .map(escapeCsvTextCell)
      .join(','),
    ...jlRows.map((r) => {
      const isDebit = r.amount_cents > 0n;
      const absYuan = formatCentsToYuan(isDebit ? r.amount_cents : -r.amount_cents);
      return [
        escapeCsvTextCell(r.entry_id),
        escapeCsvTextCell(r.period),
        escapeCsvTextCell(r.entry_date),
        escapeCsvTextCell(r.line_no.toString()),
        escapeCsvTextCell(r.account_code),
        escapeCsvTextCell(r.account_name),
        escapeCsvTextCell(isDebit ? '借' : '贷'),
        escapeCsvAmountCell(absYuan),
        escapeCsvTextCell(r.currency),
        escapeCsvTextCell(r.memo || r.description),
        escapeCsvTextCell(`${r.source_type}|${r.source_id}|${r.source_event}`),
        escapeCsvTextCell(r.posted_by),
        escapeCsvTextCell(r.reversal_of_entry_id ?? ''),
      ].join(',');
    }),
  ];
  const journalCsvPath = path.join(exportDir, '02_posted_journal_lines.csv');
  writeFileSync(journalCsvPath, '\uFEFF' + journalCsvLines.join('\r\n') + '\r\n', 'utf8');
  ensurePrivateFile(journalCsvPath);

  // 3. Originals manifest & copy
  const artifacts = handle.db
    .prepare(
      `SELECT da.id, da.document_id, d.doc_type, d.invoice_no, d.verification_status, d.usage_confirm_status,
              da.format, da.original_filename, da.stored_rel_path, da.sha256, da.byte_size
       FROM document_artifacts da
       JOIN documents d ON d.id = da.document_id
       ORDER BY da.created_at, da.id`,
    )
    .all() as Array<{
    id: string;
    document_id: string;
    doc_type: string;
    invoice_no: string | null;
    verification_status: string;
    usage_confirm_status: string;
    format: string;
    original_filename: string;
    stored_rel_path: string;
    sha256: string;
    byte_size: bigint;
  }>;

  const copiedOriginals: Array<{
    artifactId: string;
    documentId: string;
    docType: string;
    invoiceNo: string | null;
    verificationStatus: string;
    usageConfirmStatus: string;
    format: string;
    exportedFilename: string;
    sha256: string;
    bytes: number;
  }> = [];

  for (const a of artifacts) {
    const src = resolveSafeSubpath(handle.dataDir, a.stored_rel_path);
    if (!existsSync(src)) continue;
    const safeName = `${a.id}_${path.basename(a.stored_rel_path)}`;
    const dst = path.join(originalsDir, safeName);
    copyFileSync(src, dst);
    ensurePrivateFile(dst);
    copiedOriginals.push({
      artifactId: a.id,
      documentId: a.document_id,
      docType: a.doc_type,
      invoiceNo: a.invoice_no,
      verificationStatus: a.verification_status,
      usageConfirmStatus: a.usage_confirm_status,
      format: a.format,
      exportedFilename: `originals/${safeName}`,
      sha256: sha256File(dst),
      bytes: Number(a.byte_size),
    });
  }

  const origCsvLines = [
    ['原件ID', '凭证ID', '类型', '发票号码(文本)', '查验状态', '用途确认状态', '格式', '导出文件名', 'SHA256', '字节数']
      .map(escapeCsvTextCell)
      .join(','),
    ...copiedOriginals.map((o) =>
      [
        o.artifactId,
        o.documentId,
        o.docType,
        o.invoiceNo ?? '',
        o.verificationStatus,
        o.usageConfirmStatus,
        o.format,
        o.exportedFilename,
        o.sha256,
        String(o.bytes),
      ]
        .map(escapeCsvTextCell)
        .join(','),
    ),
  ];
  const origCsvPath = path.join(exportDir, '03_originals_manifest.csv');
  writeFileSync(origCsvPath, '\uFEFF' + origCsvLines.join('\r\n') + '\r\n', 'utf8');
  ensurePrivateFile(origCsvPath);

  const coverage = ledgerCoverageCheck(handle);
  const manifestPath = path.join(exportDir, 'handover_manifest.json');
  const manifest = {
    format: 'merid-opcbot-handover-v1',
    bookId: handle.bookId,
    exportedAt: new Date().toISOString(),
    outboundSent: false,
    summary,
    coverageCheck: coverage,
    csvFiles: [
      '01_four_numbers_summary.csv',
      '02_posted_journal_lines.csv',
      '03_originals_manifest.csv',
    ],
    originals: copiedOriginals,
    disclaimer:
      '本交接包仅在本地生成，未向任何外部机构或模型发送；请由用户自行审阅并递交。导出交接包不等同于《会计档案管理办法》及财会〔2020〕6号要求的法定电子会计档案归档。',
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  ensurePrivateFile(manifestPath);

  writeAuditLog(handle, {
    eventType: 'handover_pack_exported',
    actorKind: 'human',
    actorId: 'local_operator',
    targetType: 'export_pack',
    targetId: folderName,
    detail: { originalCount: copiedOriginals.length, csvCount: 3 },
  });

  return {
    exportDir,
    csvFiles: [summaryCsvPath, journalCsvPath, origCsvPath],
    manifestPath,
    originalFilesCopied: copiedOriginals.length,
    disclaimer: manifest.disclaimer,
  };
}
