/**
 * 3-minute offline end-to-end synthetic demo (zero network, zero external LLM).
 *
 * Complete full-edition closed loop:
 *   1. CRM customer creation with alias dedup & human provenance lock.
 *   2. Contract + milestones + Legal (CLO) & IP background review (no green light, no auto-edit).
 *   3. Expense invoice pool intake (cloud invoice + title-mismatch sample) -> batch linked to customer -> human reimburse -> ERP draft.
 *   4. Milestone 1 fulfillment + partial bank receipt + output e-invoice XML ingest (unverified by default).
 *   5. Independent human confirmation posts drafts (exact draftVersion bound) & allocates partial settlement.
 *   6. Outputs 4 strictly separated numbers AND single-customer real net profit.
 *   7. Generates monthly single-set-ready electronic accounting archive bundle + Four-Properties Report.
 *   8. Exports Excel-compatible UTF-8 BOM CSVs + structured Markdown summary + SQLite online backup/restore drill.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupBook, openBook, restoreBook } from './db.js';
import {
  allocateSettlementHuman,
  createDraftEntry,
  createMilestone,
  ensureAccountingPeriod,
  getFourNumbersSummary,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  markMilestoneFulfilled,
  postDraftEntryHuman,
  recordBankReceipt,
  seedDefaultAccounts,
  upsertCompanyProfile,
} from './ledger.js';
import { createCustomer, getCustomerProfitSummary, updateCustomerField } from './crm.js';
import { createContractWithMilestones } from './contracts.js';
import { createExpenseBatchDraft, ingestXmlUpload, reimburseExpenseBatchHuman } from './expense.js';
import { generateMonthlyArchive } from './archive.js';
import { recordInteractionTrace } from './traces.js';
import { ingestEInvoiceByImportId, registerControlledImport } from './einvoice-xml.js';
import { ipCheckContractBackgroundIp, legalReviewContract, taxAdviseInvoice } from './agents.js';
import { exportLocalHandoverPack } from './export.js';
import { parseYuanToCents } from './money.js';

export interface DemoOutput {
  dataDir: string;
  backupDir: string;
  restoredDir: string;
  contractId: string;
  milestoneId: string;
  legalStatus: string;
  legalFindingCategories: string[];
  ipStatus: string;
  ipFindingCategories: string[];
  taxCalculationStatus: string;
  taxTotalYuan: string;
  invoiceNo: string | null;
  invoiceVerificationStatus: string;
  expenseBatchId: string;
  customerProfit: ReturnType<typeof getCustomerProfitSummary>;
  summary: ReturnType<typeof getFourNumbersSummary>;
  coverageAfterPosting: ReturnType<typeof ledgerCoverageCheck>;
  archiveId: string;
  archiveFourPropertiesOk: boolean;
  traceCount: number;
  handoverDir: string;
  handoverCsvCount: number;
  markdownPath: string;
  backupIntegrityCheck: string;
  restoredVerifiedOriginals: number;
}

export async function runOfflineDemo(options?: {
  workDir?: string;
  fixturesDir?: string;
  keepFiles?: boolean;
}): Promise<DemoOutput> {
  const baseDir = options?.workDir ?? mkdtempSync(path.join(os.tmpdir(), 'merid-opcbot-demo-'));
  const dataDir = path.join(baseDir, 'live-book');
  const backupDir = path.join(baseDir, 'backup-snapshot');
  const restoredDir = path.join(baseDir, 'restored-book');
  const fixturesDir =
    options?.fixturesDir ?? path.resolve(import.meta.dirname, '..', '..', 'fixtures');

  const contractPath = path.join(fixturesDir, 'synthetic-contract-small-scale.txt');
  const invoiceXmlPath = path.join(fixturesDir, 'synthetic-einvoice-small-scale.xml');
  const cloudExpXmlPath = path.join(fixturesDir, 'synthetic-einvoice-expense-cloud.xml');
  const contractText = readFileSync(contractPath, 'utf8');

  const book = openBook(dataDir, { bookId: 'book_demo_small_scale_001' });
  try {
    seedDefaultAccounts(book);
    ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
    upsertCompanyProfile(book, {
      legalName: '示例一人科技有限公司（合成演示主体）',
      taxId: '91000000DEMO0001X1',
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      region: '上海（合成示例）',
    });

    // Step 1: CRM customer creation + human lock
    const partyId = createCustomer(book, {
      id: 'pty_demo_client',
      kind: 'customer',
      name: '合成客户甲企业（测试）',
      aliases: ['甲企业', 'DemoClientA'],
      taxId: '91000000DEMO0002X2',
      taxpayerType: 'general',
      stage: 'won',
      contactName: '林经理（合成）',
      contactTitle: '采购负责人',
      contactPhone: '13800000001',
      invoiceTitle: '合成客户甲企业（测试）',
      source: 'human',
    });
    // Attempt AI override on locked field -> blocked & logged as conflict (never overwrites!)
    updateCustomerField(book, {
      partyId,
      fieldName: 'invoice_title',
      value: 'AI 猜测错误抬头',
      source: 'ai',
      reason: '演示 AI 写入冲突拦截',
    });

    // Step 2: Contract + 2 milestones + CLO / IP review
    const contractId = createContractWithMilestones(book, {
      id: 'ctr_demo_001',
      partyId,
      contractNo: 'HT-2026-DEMO-01',
      title: '合成境内软件咨询与技术服务合同',
      contractAmountCents: parseYuanToCents('100000.00'),
      status: 'signed',
      signedDate: '2026-02-01',
      rawText: contractText,
    });

    const ms1 = createMilestone(book, {
      id: 'ms_demo_001',
      contractId,
      seqNo: 1,
      title: '一期交付验收（本期履约并放弃免税开 1% 专票）',
      amountCents: parseYuanToCents('50000.00'),
      recognitionRule: '双方完成客观验收清单确认时确认收入与应收',
      evidenceRequired: '验收确认单（合成）',
    });
    createMilestone(book, {
      id: 'ms_demo_002',
      contractId,
      seqNo: 2,
      title: '二期交付（尚未履约，不应报缺账）',
      amountCents: parseYuanToCents('50000.00'),
      recognitionRule: '二期验收完成时确认收入与应收',
      evidenceRequired: '二期验收确认单（合成）',
    });

    const legal = legalReviewContract(book, { contractId, contractText });
    const ip = ipCheckContractBackgroundIp(book, { contractId, contractText });

    // Step 3: Expense invoice pool intake -> batch -> human reimburse -> ERP draft
    const cloudIngest = ingestXmlUpload(book, {
      originalFilename: 'synthetic-einvoice-expense-cloud.xml',
      xmlBuffer: readFileSync(cloudExpXmlPath),
      sourceChannel: 'local_maildir',
      partyId,
      contractId,
      expenseCategory: 'cloud_infra',
    });
    const batchDraft = createExpenseBatchDraft(book, {
      title: '甲企业项目云算力费用包',
      documentIds: [cloudIngest.documentId],
      partyId,
      contractId,
      expenseCategory: 'cloud_infra',
    });
    const humanConfirm = issueHumanConfirmation({
      actorId: 'demo_owner',
      authContext: 'local_cli_explicit_confirm',
      expectedDraftVersion: 1n,
    });
    const reimbursed = reimburseExpenseBatchHuman(
      book,
      { batchId: batchDraft.batchId, period: '2026-Q1', entryDate: '2026-02-14' },
      humanConfirm,
    );

    // Step 4: Milestone 1 fulfillment + partial bank receipt + output e-invoice
    markMilestoneFulfilled(book, {
      milestoneId: ms1,
      fulfilledAt: '2026-02-15',
      taxObligationDate: '2026-02-15',
      evidenceRef: 'ACCEPT-DEMO-2026-01',
    });
    const receipt = recordBankReceipt(book, {
      bankCode: 'DEMO_BANK',
      accountTail: '0001',
      txnId: 'TXN-DEMO-20260220-01',
      receiptDate: '2026-02-20',
      amountCents: parseYuanToCents('20000.00'),
      contractId,
      milestoneId: ms1,
    });

    const taxAdvice = taxAdviseInvoice({
      buyerName: '合成客户甲企业（测试）',
      itemNameSuggestion: '*现代服务*软件咨询服务',
      vatInput: {
        taxpayerType: 'small_scale',
        filingCycle: 'quarterly',
        currency: 'CNY',
        taxPeriod: '2026-Q1',
        transactions: [
          {
            id: 'tx_other_ordinary',
            label: '季内其他未开票普通服务',
            amountExTaxCents: parseYuanToCents('200000.00'),
            taxObligationDate: '2026-01-20',
            isSpecialInvoice: false,
            isUninvoiced: true,
            transactionScope: 'domestic_ordinary_service',
          },
          {
            id: ms1,
            label: '本合同里程碑一期（放弃免税开 1% 专票）',
            amountExTaxCents: parseYuanToCents('50000.00'),
            taxObligationDate: '2026-02-15',
            isSpecialInvoice: true,
            waiveExemption: true,
            waiveReduction: false,
            transactionScope: 'domestic_ordinary_service',
          },
        ],
      },
    });

    const staged = registerControlledImport(book, {
      sourceKind: 'einvoice_xml',
      localFilePath: invoiceXmlPath,
    });
    const ingested = ingestEInvoiceByImportId(book, {
      importId: staged.importId,
      contractId,
      milestoneId: ms1,
      actorKind: 'human',
      actorId: 'demo_owner',
    });

    // Step 5: Revenue & cash drafts + human confirm posting & settlement allocation
    const arDraft = createDraftEntry(book, {
      period: '2026-Q1',
      entryDate: '2026-02-15',
      description: '确认一期服务收入与应收（小规模 1% 减按征收专票）',
      sourceType: 'contract_milestone',
      sourceId: ms1,
      sourceEvent: 'revenue_recognized',
      partyId,
      contractId,
      milestoneId: ms1,
      documentId: ingested.documentId,
      lines: [
        { accountCode: '1122', amountCents: parseYuanToCents('50500.00'), memo: '应收账款' },
        { accountCode: '6001', amountCents: parseYuanToCents('-50000.00'), memo: '主营业务收入(不含税)' },
        { accountCode: '2221.01', amountCents: parseYuanToCents('-500.00'), memo: '应交增值税(3%减按1%)' },
      ],
      actorKind: 'mcp_tool',
      actorId: 'agent_cfo',
    });
    const cashDraft = createDraftEntry(book, {
      period: '2026-Q1',
      entryDate: '2026-02-20',
      description: '收到客户部分回款 ¥20,000.00（不重复确认收入）',
      sourceType: 'bank_receipt',
      sourceId: receipt.documentId,
      sourceEvent: 'cash_collected',
      partyId,
      contractId,
      milestoneId: ms1,
      documentId: receipt.documentId,
      lines: [
        { accountCode: '1002', amountCents: parseYuanToCents('20000.00'), memo: '银行存款' },
        { accountCode: '1122', amountCents: parseYuanToCents('-20000.00'), memo: '冲减应收账款' },
      ],
      actorKind: 'mcp_tool',
      actorId: 'agent_cfo',
    });

    postDraftEntryHuman(book, arDraft.entryId, humanConfirm);
    postDraftEntryHuman(book, cashDraft.entryId, humanConfirm);
    postDraftEntryHuman(book, reimbursed.erpEntryId, humanConfirm);

    allocateSettlementHuman(
      book,
      {
        direction: 'ar_receipt',
        partyId,
        itemLineId: arDraft.lineIds[0]!,
        cashLineId: cashDraft.lineIds[1]!,
        allocatedCents: parseYuanToCents('20000.00'),
        allocatedDate: '2026-02-20',
        reason: '核销部分回款',
      },
      humanConfirm,
    );

    // Step 6: Four numbers + Single-customer real net profit
    const summary = getFourNumbersSummary(book, { contractId });
    const customerProfit = getCustomerProfitSummary(book, partyId);
    const coverageAfterPosting = ledgerCoverageCheck(book);

    // Step 6b: Seed 2 synthetic Human-AI Understanding Traces
    recordInteractionTrace(book, {
      id: 'trc_demo_001',
      sourceAgent: 'opc-cfo',
      userPrompt: '甲企业回款 2 万，之前的云算力 3180 块也算他们项目成本里',
      aiUnderstanding: '我理解为：把云算力发票 ¥3,180.00 打包归入「合成客户甲企业（测试）」项目成本待你确认，同时登记收到甲企业部分回款 ¥20,000.00 待你确认记账并抵扣一期合同款。',
      moduleChanges: [
        {
          moduleName: '发票池',
          targetType: 'expense_batch',
          targetId: batchDraft.batchId,
          actionLabel: '新建费用包并关联客户',
          beforeValue: '未归属进项发票',
          afterValue: '甲企业项目云算力费用包（¥3,180.00）',
          status: '已写入',
        },
        {
          moduleName: 'ERP',
          targetType: 'journal_entry',
          targetId: reimbursed.erpEntryId,
          actionLabel: '生成公司支出待确认记账单',
          beforeValue: '无',
          afterValue: '管理费用/银行存款 ¥3,180.00',
          status: '待老板确认',
        },
        {
          moduleName: 'ERP',
          targetType: 'journal_entry',
          targetId: cashDraft.entryId,
          actionLabel: '生成收款待确认记账单',
          beforeValue: '已收款 ¥0.00',
          afterValue: '已收款 ¥20,000.00',
          status: '待老板确认',
        },
      ],
    });
    recordInteractionTrace(book, {
      id: 'trc_demo_002',
      sourceAgent: 'opc-clo',
      userPrompt: '帮我扫一下甲企业这份软件咨询合同有没有坑，尤其是源码归属',
      aiUnderstanding: '我理解为：只对合同原文做风险定位提醒（绝不自动改原文、不打绿灯），重点检查模糊验收、高额违约金、排他条款以及通用底层框架（背景 IP）被买断风险。',
      moduleChanges: [
        {
          moduleName: '合同',
          targetType: 'contract',
          targetId: contractId,
          actionLabel: '标记法务与知产原文风险',
          beforeValue: '未自查',
          afterValue: `发现 ${legal.findings.length + ip.findings.length} 处风险提示（含背景 IP 买断预警）`,
          status: '已写入',
        },
      ],
    });

    // Step 7: Monthly single-set-ready archive bundle & four-properties report
    const archive = generateMonthlyArchive(book, '2026-02', { createdBy: 'demo_owner' });

    // Step 8: Excel-compatible CSV + Markdown summary + SQLite backup/restore drill
    const pack = exportLocalHandoverPack(book, { outDirName: 'demo_handover_pack' });
    await backupBook(book, backupDir);
    book.close();

    const restored = restoreBook(backupDir, restoredDir);

    const out: DemoOutput = {
      dataDir,
      backupDir,
      restoredDir,
      contractId,
      milestoneId: ms1,
      legalStatus: legal.status,
      legalFindingCategories: legal.findings.map((f) => f.category),
      ipStatus: ip.status,
      ipFindingCategories: ip.findings.map((f) => f.category),
      taxCalculationStatus: taxAdvice.calculation.status,
      taxTotalYuan:
        taxAdvice.calculation.status === 'supported_estimate'
          ? taxAdvice.calculation.totalTaxCents
          : 'N/A',
      invoiceNo: ingested.invoiceNo,
      invoiceVerificationStatus: ingested.verificationStatus,
      expenseBatchId: batchDraft.batchId,
      customerProfit,
      summary,
      coverageAfterPosting,
      archiveId: archive.archiveId,
      archiveFourPropertiesOk:
        archive.report.authenticity.ok &&
        archive.report.integrity.ok &&
        archive.report.usability.ok &&
        archive.report.security.ok,
      traceCount: 2,
      handoverDir: pack.exportDir,
      handoverCsvCount: pack.csvFiles.length,
      markdownPath: pack.markdownPath,
      backupIntegrityCheck: restored.integrityCheck,
      restoredVerifiedOriginals: restored.verifiedOriginals,
    };

    if (!options?.keepFiles && !options?.workDir) {
      rmSync(baseDir, { recursive: true, force: true });
    }
    return out;
  } catch (err) {
    try {
      book.close();
    } catch {
      // ignore double close
    }
    throw err;
  }
}
