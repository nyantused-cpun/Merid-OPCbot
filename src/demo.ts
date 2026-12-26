/**
 * 3-minute offline end-to-end synthetic demo (zero network, zero external LLM).
 *
 * Demonstrates the EXACT SYZ-490 / SYZ-489 MVP closed loop:
 *   1. Open a synthetic one-person LLC domestic service contract.
 *   2. Legal digital employee locates vague acceptance clause (no auto-edit, no green light).
 *   3. IP digital employee locates background IP buyout risk + outputs softcopyright/trademark checklists.
 *   4. Operator confirms milestone fulfillment + records a partial bank receipt.
 *   5. Tax digital employee gives deterministic 2026 small-scale VAT advisory & invoice checklist.
 *   6. Controlled import ID ingest of whitelisted 数电票 XML (unverified by default).
 *   7. Independent human confirmation posts drafts (exact draftVersion bound) & allocates partial settlement.
 *   8. Print the 4 strictly separated numbers (合同金额 / 剩余应收 / 已开票 / 已收款).
 *   9. Export a formula-safe local CSV handover pack + SHA-256 original-file manifest.
 *  10. Run a consistent SQLite online backup + originals restore verification drill.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupBook, openBook, restoreBook } from './db.js';
import {
  allocateSettlementHuman,
  createContract,
  createDraftEntry,
  createMilestone,
  createParty,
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
  summary: ReturnType<typeof getFourNumbersSummary>;
  coverageAfterPosting: ReturnType<typeof ledgerCoverageCheck>;
  handoverDir: string;
  handoverCsvCount: number;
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

    const partyId = createParty(book, {
      id: 'pty_demo_client',
      kind: 'customer',
      name: '合成客户甲企业（测试）',
      taxId: '91000000DEMO0002X2',
      taxpayerType: 'general',
    });

    // Contract total = ¥100,000.00 (2 milestones: ¥50,000 fulfilled + ¥50,000 pending)
    const contractId = createContract(book, {
      id: 'ctr_demo_001',
      partyId,
      title: '合成境内软件咨询与技术服务合同',
      contractAmountCents: parseYuanToCents('100000.00'),
      status: 'signed',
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

    // Step 2: Legal review (NO green light, NO auto-edit)
    const legal = legalReviewContract(book, { contractId, contractText });

    // Step 3: IP background check + self-service checklists
    const ip = ipCheckContractBackgroundIp(book, { contractId, contractText });

    // Step 4: Confirm milestone 1 fulfillment + record partial bank receipt (¥20,000.00)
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

    // Step 5: Tax advisory (small-scale quarterly: ¥200,000 ordinary uninvoiced + ¥50,000 waived-exemption 1% special)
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
            waiveReduction: false, // keep 1% reduction!
            transactionScope: 'domestic_ordinary_service',
          },
        ],
      },
    });

    // Step 6: Controlled import ID ingest of whitelisted 数电票 XML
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

    // Step 7: Create drafts for receivable (¥50,500 = ¥50,000 revenue + ¥500 VAT 1%) & partial receipt (¥20,000)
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

    // Independent human confirmation binding exact draft version
    const confirmV1 = issueHumanConfirmation({
      actorId: 'demo_owner',
      authContext: 'local_cli_explicit_confirm',
      expectedDraftVersion: arDraft.draftVersion,
    });
    postDraftEntryHuman(book, arDraft.entryId, confirmV1);
    postDraftEntryHuman(book, cashDraft.entryId, confirmV1);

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
      confirmV1,
    );

    // Step 8: Independent 4 numbers & coverage check
    const summary = getFourNumbersSummary(book, { contractId });
    const coverageAfterPosting = ledgerCoverageCheck(book);

    // Step 9: Local CSV handover pack
    const pack = exportLocalHandoverPack(book, { outDirName: 'demo_handover_pack' });

    // Step 10: Consistent SQLite online backup + originals restore drill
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
      summary,
      coverageAfterPosting,
      handoverDir: pack.exportDir,
      handoverCsvCount: pack.csvFiles.length,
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
