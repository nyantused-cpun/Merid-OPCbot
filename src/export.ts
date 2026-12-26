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
import { listCustomers } from './crm.js';
import { listContracts } from './contracts.js';
import { listInvoices } from './expense.js';
import { formatVerifyStateLabel } from './invoice-verifier.js';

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
  markdownPath: string;
  manifestPath: string;
  originalFilesCopied: number;
  disclaimer: string;
}

const STAGE_CN: Record<string, string> = {
  lead: '线索', active: '跟进中', won: '已签约', paused: '暂停', archived: '归档',
};
const CTR_STATUS_CN: Record<string, string> = {
  draft: '草稿', signed: '已签约', delivering: '履约中', completed: '已完成', terminated: '已终止',
};
const REVIEW_CN: Record<string, string> = {
  not_reviewed: '未自查', needs_attention: '发现风险', manual_review_required: '待人工复核',
};
const DOC_TYPE_CN: Record<string, string> = {
  einvoice_in: '支出票（进项）', einvoice_out: '开出去的票（销项）', einvoice_red: '红字票', expense_receipt: '费用票',
};
const DOC_STATUS_CN: Record<string, string> = {
  ingested: '待核对', matched: '已报销', exception: '异常待排查',
};

function fmtLocalExportTime(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return iso ?? '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const hh = pad(Math.floor(Math.abs(offMin) / 60));
  const mm = pad(Math.abs(offMin) % 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (UTC${sign}${hh}:${mm})`;
}

export function buildMarkdownSummary(handle: BookHandle): string {
  const summary = getFourNumbersSummary(handle);
  const customers = listCustomers(handle);
  const contracts = listContracts(handle);
  const invoices = listInvoices(handle).filter(
    (i) => i.dedupNamespace !== 'parse_exception' && i.dedupNamespace !== 'conflict_exception',
  );

  const totalRev = customers.reduce((s, c) => s + Number(c.profit.recognizedRevenueExTaxYuan), 0);
  const totalExp = customers.reduce((s, c) => s + Number(c.profit.reimbursedExpenseExTaxYuan), 0);
  const totalNet = totalRev - totalExp;

  const lines: string[] = [
    `# Merid-OPCbot 经营账表汇总`,
    ``,
    `- 账套编号：\`${handle.bookId}\``,
    `- 导出时间：\`${fmtLocalExportTime()}\``,
    ``,
    `## 一、四数分离与简易利润表`,
    ``,
    `| 指标 | 金额（CNY） | 口径说明 |`,
    `| --- | ---: | --- |`,
    `| 签约合同总额 | ${summary.contractAmountYuan} | 非终止合同签约总额 |`,
    `| 已确认不含税收入 | ${summary.revenueExTaxYuan} | 已正式记账收入合计 |`,
    `| 已开票票面合计 | ${summary.invoicedTotalYuan} | 非异常销项数电票扣红票 |`,
    `| 实际收到钱 | ${summary.collectedCashYuan} | 已正式记账回款合计 |`,
    `| 还差多少没收 | ${summary.outstandingReceivableYuan} | 已记账应收扣除已抵扣回款 |`,
    `| 已正式记账公司支出（不含税参考） | ${totalExp.toFixed(2)} | 已人工确认并过账的费用包 |`,
    `| 实际赚到（净利参考） | ${totalNet.toFixed(2)} | 仅供参考，非正式法定财报 |`,
    ``,
    `## 二、CRM 客户台账与单客户净利`,
    ``,
    `| 客户 | 阶段 | 合同总额 | 已确认收入 | 已收款 | 已算支出 | 实际赚到（净利） |`,
    `| --- | --- | ---: | ---: | ---: | ---: | ---: |`,
    ...customers.map(
      (c) =>
        `| ${c.name.replaceAll('|', '/')} | ${STAGE_CN[c.stage] ?? c.stage} | ${c.profit.contractTotalYuan} | ${c.profit.recognizedRevenueExTaxYuan} | ${c.profit.collectedCashYuan} | ${c.profit.reimbursedExpenseExTaxYuan} | ${c.profit.netProfitExTaxYuan} |`,
    ),
    ``,
    `## 三、合同与风险概览`,
    ``,
    `| 合同 | 客户 | 状态 | 合同金额 | 进度 | 法务提醒 | 知产提醒 |`,
    `| --- | --- | --- | ---: | :---: | --- | --- |`,
    ...contracts.map(
      (c) =>
        `| ${c.title.replaceAll('|', '/')} | ${c.partyName.replaceAll('|', '/')} | ${CTR_STATUS_CN[c.status] ?? c.status} | ${c.contractAmountYuan} | ${c.fulfilledCount}/${c.milestoneCount} 期 | ${REVIEW_CN[c.legalReviewStatus] ?? c.legalReviewStatus} | ${REVIEW_CN[c.ipReviewStatus] ?? c.ipReviewStatus} |`,
    ),
    ``,
    `## 四、有效发票池明细（已排除畸形坏票占位行）`,
    ``,
    `| 发票号码 | 类型 | 日期 | 对方单位 | 购买方抬头 | 价税合计 | 状态 | 备注/预警 |`,
    `| --- | --- | --- | --- | --- | ---: | --- | --- |`,
    ...invoices.map((i) => {
      const warn = [
        i.titleMismatch ? '抬头不符' : '',
        i.isPaperInvoice ? '纸质票需留原件' : '',
        i.verifyState && i.verifyState !== 'unverified' ? formatVerifyStateLabel(i.verifyState, i.verifyChannel) : '',
        i.exceptionReason ? '异常待排查' : '',
      ]
        .filter(Boolean)
        .join('；');
      return `| ${i.invoiceNo ?? i.id} | ${DOC_TYPE_CN[i.docType] ?? i.docType} | ${i.issueDate ?? ''} | ${(i.sellerName ?? '').replaceAll('|', '/')} | ${(i.buyerName ?? '').replaceAll('|', '/')} | ${i.totalIncTaxYuan} | ${DOC_STATUS_CN[i.status] ?? i.status} | ${warn || '正常'} |`;
    }),
    ``,
    `> 说明：本汇总文件仅在本地生成，供人工查阅或交付专业财税人员核对，不构成法定审计报告或税务申报表。`,
  ];

  return lines.join('\n') + '\n';
}

export function buildExcelCompatibleCsv(
  handle: BookHandle,
  kind: 'customers' | 'contracts' | 'invoices' | 'summary',
): string {
  if (kind === 'summary') {
    const s = getFourNumbersSummary(handle);
    return (
      '\uFEFF' +
      [
        ['指标', '金额_CNY', '口径说明'].map(escapeCsvTextCell).join(','),
        [escapeCsvTextCell('CRM合同金额'), escapeCsvAmountCell(s.contractAmountYuan), escapeCsvTextCell('非终止合同签约总额')].join(','),
        [escapeCsvTextCell('剩余应收'), escapeCsvAmountCell(s.outstandingReceivableYuan), escapeCsvTextCell('已过账应收扣净核销（绝不为负）')].join(','),
        [escapeCsvTextCell('未分配回款'), escapeCsvAmountCell(s.unallocatedReceiptYuan), escapeCsvTextCell('已收款未核销余额')].join(','),
        [escapeCsvTextCell('已开票票面合计'), escapeCsvAmountCell(s.invoicedTotalYuan), escapeCsvTextCell('非异常销项扣红票')].join(','),
        [escapeCsvTextCell('已收款资金到账'), escapeCsvAmountCell(s.collectedCashYuan), escapeCsvTextCell('已过账回款凭证')].join(','),
        [escapeCsvTextCell('已确认不含税收入'), escapeCsvAmountCell(s.revenueExTaxYuan), escapeCsvTextCell('已过账收入贷方合计')].join(','),
        [escapeCsvTextCell('已记录销项/应交税额'), escapeCsvAmountCell(s.outputTaxYuan), escapeCsvTextCell('已过账 2221.01 贷方合计')].join(','),
      ].join('\r\n') +
      '\r\n'
    );
  }
  if (kind === 'customers') {
    const customers = listCustomers(handle);
    return (
      '\uFEFF' +
      [
        ['客户ID', '名称', '阶段', '联系人', '税号', '开票抬头', '合同总额_CNY', '已确认收入_CNY', '已收款_CNY', '已报销费用_CNY', '真实净利_不含税_CNY']
          .map(escapeCsvTextCell)
          .join(','),
        ...customers.map((c) =>
          [
            escapeCsvTextCell(c.id),
            escapeCsvTextCell(c.name),
            escapeCsvTextCell(STAGE_CN[c.stage] ?? c.stage),
            escapeCsvTextCell(c.contactName ?? ''),
            escapeCsvTextCell(c.taxId ?? ''),
            escapeCsvTextCell(c.invoiceTitle ?? ''),
            escapeCsvAmountCell(c.profit.contractTotalYuan),
            escapeCsvAmountCell(c.profit.recognizedRevenueExTaxYuan),
            escapeCsvAmountCell(c.profit.collectedCashYuan),
            escapeCsvAmountCell(c.profit.reimbursedExpenseExTaxYuan),
            escapeCsvAmountCell(c.profit.netProfitExTaxYuan),
          ].join(','),
        ),
      ].join('\r\n') +
      '\r\n'
    );
  }
  if (kind === 'contracts') {
    const contracts = listContracts(handle);
    return (
      '\uFEFF' +
      [
        ['合同ID', '合同号', '标题', '客户', '状态', '合同金额_CNY', '已开票_CNY', '已收款_CNY', '剩余应收_CNY', '里程碑进度', '法务状态', '知产状态']
          .map(escapeCsvTextCell)
          .join(','),
        ...contracts.map((c) =>
          [
            escapeCsvTextCell(c.id),
            escapeCsvTextCell(c.contractNo ?? ''),
            escapeCsvTextCell(c.title),
            escapeCsvTextCell(c.partyName),
            escapeCsvTextCell(CTR_STATUS_CN[c.status] ?? c.status),
            escapeCsvAmountCell(c.contractAmountYuan),
            escapeCsvAmountCell(c.invoicedTotalYuan),
            escapeCsvAmountCell(c.collectedCashYuan),
            escapeCsvAmountCell(c.outstandingReceivableYuan),
            escapeCsvTextCell(`${c.fulfilledCount}/${c.milestoneCount} 期`),
            escapeCsvTextCell(REVIEW_CN[c.legalReviewStatus] ?? c.legalReviewStatus),
            escapeCsvTextCell(REVIEW_CN[c.ipReviewStatus] ?? c.ipReviewStatus),
          ].join(','),
        ),
      ].join('\r\n') +
      '\r\n'
    );
  }
  const invoices = listInvoices(handle).filter(
    (i) => i.dedupNamespace !== 'parse_exception' && i.dedupNamespace !== 'conflict_exception',
  );
  return (
    '\uFEFF' +
    [
      ['票据ID', '发票号码(文本)', '类型', '日期', '销方', '购方', '不含税_CNY', '税额_CNY', '价税合计_CNY', '状态', '抬头不符', '纸质票', '费用包ID', '查验状态']
        .map(escapeCsvTextCell)
        .join(','),
      ...invoices.map((i) =>
        [
          escapeCsvTextCell(i.id),
          escapeCsvTextCell(i.invoiceNo ?? ''),
          escapeCsvTextCell(DOC_TYPE_CN[i.docType] ?? i.docType),
          escapeCsvTextCell(i.issueDate ?? ''),
          escapeCsvTextCell(i.sellerName ?? ''),
          escapeCsvTextCell(i.buyerName ?? ''),
          escapeCsvAmountCell(i.totalExTaxYuan),
          escapeCsvAmountCell(i.totalTaxYuan),
          escapeCsvAmountCell(i.totalIncTaxYuan),
          escapeCsvTextCell(DOC_STATUS_CN[i.status] ?? i.status),
          escapeCsvTextCell(i.titleMismatch ? '是' : '否'),
          escapeCsvTextCell(i.isPaperInvoice ? '是(需留纸质原件)' : '否'),
          escapeCsvTextCell(i.batchId ?? ''),
          escapeCsvTextCell(formatVerifyStateLabel(i.verifyState, i.verifyChannel)),
        ].join(','),
      ),
    ].join('\r\n') +
    '\r\n'
  );
}

/**
 * Exports a local, formula-safe CSV handover pack + SHA-256 original-file manifest
 * for the user to manually hand over to a licensed accounting firm / advisor.
 */
export function exportLocalHandoverPack(
  handle: BookHandle,
  options?: { outDirName?: string; actorKind?: 'human' | 'mcp_tool'; actorId?: string },
): HandoverPackResult {
  const safeBase = (options?.outDirName ?? `handover_${new Date().toISOString().replaceAll(/[:.]/g, '-')}`)
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80) || 'handover_pack';
  const exportDir = resolveSafeSubpath(path.join(handle.dataDir, 'exports'), safeBase);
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

  // 4. CRM customers & profit CSV
  const customersCsvPath = path.join(exportDir, '04_crm_customers_profit.csv');
  writeFileSync(customersCsvPath, buildExcelCompatibleCsv(handle, 'customers'), 'utf8');
  ensurePrivateFile(customersCsvPath);

  // 5. Contracts CSV
  const contractsCsvPath = path.join(exportDir, '05_contracts_summary.csv');
  writeFileSync(contractsCsvPath, buildExcelCompatibleCsv(handle, 'contracts'), 'utf8');
  ensurePrivateFile(contractsCsvPath);

  // 6. Invoice pool CSV
  const invoicesCsvPath = path.join(exportDir, '06_invoice_pool.csv');
  writeFileSync(invoicesCsvPath, buildExcelCompatibleCsv(handle, 'invoices'), 'utf8');
  ensurePrivateFile(invoicesCsvPath);

  // 7. Full structured Markdown summary
  const markdownPath = path.join(exportDir, '07_opc_full_summary.md');
  writeFileSync(markdownPath, buildMarkdownSummary(handle), 'utf8');
  ensurePrivateFile(markdownPath);

  const coverage = ledgerCoverageCheck(handle);
  const manifestPath = path.join(exportDir, 'handover_manifest.json');
  const manifest = {
    format: 'merid-opcbot-handover-v2',
    bookId: handle.bookId,
    exportedAt: new Date().toISOString(),
    outboundSent: false,
    summary,
    coverageCheck: coverage,
    csvFiles: [
      '01_four_numbers_summary.csv',
      '02_posted_journal_lines.csv',
      '03_originals_manifest.csv',
      '04_crm_customers_profit.csv',
      '05_contracts_summary.csv',
      '06_invoice_pool.csv',
    ],
    markdownFile: '07_opc_full_summary.md',
    originals: copiedOriginals,
    disclaimer:
      '本交接包仅在本地生成，未向任何外部机构或模型发送；请由用户自行审阅并递交。导出交接包不等同于《会计档案管理办法》及财会〔2020〕6号要求的法定电子会计档案归档。',
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  ensurePrivateFile(manifestPath);

  writeAuditLog(handle, {
    eventType: 'handover_pack_exported',
    actorKind: options?.actorKind ?? 'human',
    actorId: options?.actorId ?? 'local_operator',
    targetType: 'export_pack',
    targetId: safeBase,
    detail: { originalCount: copiedOriginals.length, csvCount: 6 },
  });

  return {
    exportDir,
    csvFiles: [
      summaryCsvPath,
      journalCsvPath,
      origCsvPath,
      customersCsvPath,
      contractsCsvPath,
      invoicesCsvPath,
    ],
    markdownPath,
    manifestPath,
    originalFilesCopied: copiedOriginals.length,
    disclaimer: manifest.disclaimer,
  };
}
