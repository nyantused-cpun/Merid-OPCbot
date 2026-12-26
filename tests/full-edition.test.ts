import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBook } from '../src/db.js';
import {
  createDraftEntry,
  ensureAccountingPeriod,
  issueHumanConfirmation,
  postDraftEntryHuman,
  seedDefaultAccounts,
  upsertCompanyProfile,
  voidDraftEntryHuman,
} from '../src/ledger.js';
import {
  createCustomer,
  DuplicatePartyError,
  getCustomerDetail,
  getCustomerProfitSummary,
  resolveTimelineConflict,
  updateCustomerField,
} from '../src/crm.js';
import { createContractWithMilestones, getContractDetail } from '../src/contracts.js';
import {
  createExpenseBatchDraft,
  ingestXmlUpload,
  listInvoices,
  recordManualPaperExpenseInvoice,
  reimburseAndPostExpenseBatchHuman,
  reimburseExpenseBatchHuman,
  removeExceptionDocumentHuman,
} from '../src/expense.js';
import { parseWhitelistedEInvoiceXml } from '../src/einvoice-xml.js';
import {
  scanLocalMailFolder,
  scanWhitelistedInboxDir,
  setWhitelistedInboxDir,
} from '../src/mail-intake.js';
import { ARCHIVE_COMPLIANCE_NOTICE, generateMonthlyArchive } from '../src/archive.js';
import { buildExcelCompatibleCsv, buildMarkdownSummary } from '../src/export.js';
import { buildTracesCsv, buildTracesMarkdown, listInteractionTraces, recordInteractionTrace } from '../src/traces.js';
import { ipCheckContractBackgroundIp, legalReviewContract } from '../src/agents.js';
import {
  getToolsForModules,
  handleMcpToolCall,
  MCP_TOOLS,
  parseModulesFlag,
} from '../src/mcp-stdio.js';
import { startUiServer } from '../src/ui-server.js';
import { parseYuanToCents } from '../src/money.js';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', '..', 'fixtures');

function makeTempBook() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-full-test-'));
  const book = openBook(dir);
  seedDefaultAccounts(book);
  ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
  upsertCompanyProfile(book, {
    legalName: '示例一人科技有限公司（合成演示主体）',
    taxId: '91000000DEMO0001X1',
    taxpayerType: 'small_scale',
    filingCycle: 'quarterly',
  });
  return { dir, book };
}

describe('SYZ-541 Full Edition: CRM, Contracts, Expense Pool, Archive, Security & Modular MCP', () => {
  it('CRM enforces name/alias/taxId dedup and blocks AI from silently overwriting human-locked fields', () => {
    const { dir, book } = makeTempBook();
    try {
      const p1 = createCustomer(book, {
        name: '星河科技有限公司',
        aliases: ['星河科技', 'Xinghe'],
        taxId: '91310000TEST0001X1',
        invoiceTitle: '星河科技有限公司',
        stage: 'won',
        source: 'human',
      });

      // Duplicate name (ignoring suffix), alias, and taxId must all be blocked
      assert.throws(() => createCustomer(book, { name: '星河科技有限责任公司' }), DuplicatePartyError);
      assert.throws(() => createCustomer(book, { name: 'Xinghe' }), DuplicatePartyError);
      assert.throws(() => createCustomer(book, { name: '不同名称', taxId: '91310000TEST0001X1' }), DuplicatePartyError);

      // AI writes a conflicting invoice_title -> blocked & recorded as conflict
      const res = updateCustomerField(book, {
        partyId: p1,
        fieldName: 'invoice_title',
        value: 'AI 猜测抬头',
        source: 'ai',
        reason: '会议纪要推断',
      });
      assert.equal(res.relation, 'conflict');
      assert.equal(res.applied, false);
      assert.equal(res.currentValue, '星河科技有限公司');

      const detail = getCustomerDetail(book, p1);
      assert.equal(detail.customer.invoiceTitle, '星河科技有限公司');
      assert.equal(detail.customer.openConflictCount, 1);

      // Human resolves conflict keeping current value
      resolveTimelineConflict(book, { timelineId: res.timelineId, decision: 'keep_current' });
      assert.equal(getCustomerDetail(book, p1).customer.openConflictCount, 0);
      assert.equal(getCustomerDetail(book, p1).customer.invoiceTitle, '星河科技有限公司');
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('expense pool checks buyer title mismatch, hard-dedups invoices, reimburses to ERP draft, and computes customer net profit', () => {
    const { dir, book } = makeTempBook();
    try {
      const p1 = createCustomer(book, { name: '客户A公司', source: 'human' });
      const ctr = createContractWithMilestones(book, {
        partyId: p1,
        title: '技术顾问合同',
        contractAmountCents: parseYuanToCents('20000.00'),
        status: 'signed',
      });
      const text = readFileSync(path.join(FIXTURES_DIR, 'synthetic-contract-small-scale.txt'), 'utf8');
      legalReviewContract(book, { contractId: ctr, contractText: text });
      ipCheckContractBackgroundIp(book, { contractId: ctr, contractText: text });
      const ctrDetail = getContractDetail(book, ctr);
      assert.equal(ctrDetail.contract.legalReviewStatus, 'needs_attention');
      assert.equal(ctrDetail.contract.ipReviewStatus, 'needs_attention');
      assert.ok(ctrDetail.findings.some((f) => f.agentDomain === 'legal'));
      assert.ok(ctrDetail.findings.some((f) => f.agentDomain === 'ip'));

      // Cloud expense invoice (matches company title)
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const r1 = ingestXmlUpload(book, {
        originalFilename: 'cloud.xml',
        xmlBuffer: cloudXml,
        sourceChannel: 'manual_upload',
        partyId: p1,
      });
      assert.equal(r1.status, 'ingested');
      assert.equal(r1.titleMismatch, false);

      // Mismatch buyer title invoice -> flagged!
      const badTitleXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-mismatch-title.xml'));
      const r2 = ingestXmlUpload(book, {
        originalFilename: 'hotel.xml',
        xmlBuffer: badTitleXml,
        sourceChannel: 'manual_upload',
      });
      assert.equal(r2.status, 'ingested');
      assert.equal(r2.titleMismatch, true);
      assert.match(r2.titleMismatchReason ?? '', /抬头不符/);

      // Create batch draft with cloud invoice
      const batch = createExpenseBatchDraft(book, {
        title: 'A公司云费用',
        documentIds: [r1.documentId],
        partyId: p1,
        contractId: ctr,
      });
      // Hard dedup: cannot put same invoice into a second batch!
      assert.throws(
        () =>
          createExpenseBatchDraft(book, {
            title: '重复报销测试',
            documentIds: [r1.documentId],
            partyId: p1,
          }),
        /硬防重拦截/,
      );

      // Post revenue of ¥10,000 (ex-tax) + reimburse expense batch (¥3,000 ex-tax / ¥3,180 inc-tax)
      const revDraft = createDraftEntry(book, {
        period: '2026-Q1',
        entryDate: '2026-02-15',
        description: '确认顾问收入',
        sourceType: 'contract',
        sourceId: ctr,
        sourceEvent: 'rev_1',
        partyId: p1,
        contractId: ctr,
        lines: [
          { accountCode: '1122', amountCents: parseYuanToCents('10100.00') },
          { accountCode: '6001', amountCents: parseYuanToCents('-10000.00') },
          { accountCode: '2221.01', amountCents: parseYuanToCents('-100.00') },
        ],
      });
      const confirm = issueHumanConfirmation({
        actorId: 'owner',
        authContext: 'human_test_harness',
        expectedDraftVersion: 1n,
      });
      postDraftEntryHuman(book, revDraft.entryId, confirm);

      const reimb = reimburseExpenseBatchHuman(
        book,
        { batchId: batch.batchId, period: '2026-Q1', entryDate: '2026-02-16' },
        confirm,
      );
      postDraftEntryHuman(book, reimb.erpEntryId, confirm);

      const profit = getCustomerProfitSummary(book, p1);
      assert.equal(profit.contractTotalYuan, '20000.00');
      assert.equal(profit.recognizedRevenueExTaxYuan, '10000.00');
      assert.equal(profit.reimbursedExpenseExTaxYuan, '3000.00');
      assert.equal(profit.reimbursedExpenseIncTaxYuan, '3180.00');
      assert.equal(profit.netProfitExTaxYuan, '7000.00');
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses compatible real China e-invoice XML tags & scans local .eml attachments', () => {
    const compatXml = `<?xml version="1.0" encoding="UTF-8"?>
<EInvoiceData>
  <Header>
    <BasicInformation>
      <EIid>26319999000000008888</EIid>
      <IssueTime>2026-02-21 10:15:00</IssueTime>
      <GeneralOrSpecialVAT>普通发票</GeneralOrSpecialVAT>
      <TotalAmWithoutTax>100.00</TotalAmWithoutTax>
      <TotalTaxAm>6.00</TotalTaxAm>
      <TotalTax-includedAmount>106.00</TotalTax-includedAmount>
    </BasicInformation>
    <SellerInformation>
      <SellerName>测试数电供应商</SellerName>
      <SellerIdNum>91000000SUPP0001X1</SellerIdNum>
    </SellerInformation>
    <BuyerInformation>
      <BuyerName>示例一人科技有限公司（合成演示主体）</BuyerName>
      <BuyerIdNum>91000000DEMO0001X1</BuyerIdNum>
    </BuyerInformation>
    <IssuItemInformationList>
      <IssuItemInformation>
        <ItemName>*软件服务*云服务</ItemName>
        <Amount>100.00</Amount>
        <TaxRate>6%</TaxRate>
        <ComTaxAm>6.00</ComTaxAm>
      </IssuItemInformation>
    </IssuItemInformationList>
  </Header>
</EInvoiceData>`;
    const parsed = parseWhitelistedEInvoiceXml(compatXml);
    assert.equal(parsed.invoiceNo, '26319999000000008888');
    assert.equal(parsed.issueDate, '2026-02-21');
    assert.equal(parsed.totalIncTaxCents, 10600n);
    assert.equal(parsed.lines[0]?.taxRateBps, 600n);

    // Local .eml maildir attachment scan
    const { dir, book } = makeTempBook();
    try {
      const b64 = Buffer.from(compatXml, 'utf8').toString('base64');
      const eml = [
        'From: billing@example.com',
        'Subject: e-invoice',
        'Content-Type: multipart/mixed; boundary="BND123"',
        '',
        '--BND123',
        'Content-Type: text/plain; charset="utf-8"',
        '',
        '请查收数电票附件',
        '--BND123',
        'Content-Type: application/xml; name="inv.xml"',
        'Content-Disposition: attachment; filename="inv.xml"',
        'Content-Transfer-Encoding: base64',
        '',
        b64,
        '--BND123--',
      ].join('\r\n');
      writeFileSync(path.join(dir, 'mail-inbox', 'sample.eml'), eml, 'utf8');
      const scan = scanLocalMailFolder(book);
      assert.equal(scan.extractedXmls, 1);
      assert.equal(scan.ingested, 1);
      assert.equal(listInvoices(book).length, 1);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('voidDraftEntryHuman records amount & description in audit log (SYZ-490 P2 fix #1)', () => {
    const { dir, book } = makeTempBook();
    try {
      const draft = createDraftEntry(book, {
        period: '2026-Q1',
        entryDate: '2026-02-10',
        description: 'P2测试草稿摘要内容',
        sourceType: 'manual',
        sourceId: 'src_p2',
        sourceEvent: 'evt_1',
        lines: [
          { accountCode: '6602', amountCents: parseYuanToCents('1234.56') },
          { accountCode: '1002', amountCents: parseYuanToCents('-1234.56') },
        ],
      });
      const confirm = issueHumanConfirmation({
        actorId: 'owner',
        authContext: 'human_test_harness',
        expectedDraftVersion: 1n,
      });
      voidDraftEntryHuman(book, { entryId: draft.entryId, reason: '金额核对有误' }, confirm);
      const log = book.db
        .prepare(`SELECT detail_json FROM audit_log WHERE event_type = 'journal_draft_voided' AND target_id = ?`)
        .get(draft.entryId) as { detail_json: string };
      const detail = JSON.parse(log.detail_json);
      assert.equal(detail.totalDebitYuan, '1234.56');
      assert.equal(detail.description, 'P2测试草稿摘要内容');
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates monthly single-set archive with four-properties report, paper warning, and Excel/MD exports', () => {
    const { dir, book } = makeTempBook();
    try {
      const p1 = createCustomer(book, { name: '=FORMULA_NAME公司', source: 'human' });
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      ingestXmlUpload(book, { originalFilename: 'cloud.xml', xmlBuffer: cloudXml, sourceChannel: 'manual_upload', partyId: p1 });
      recordManualPaperExpenseInvoice(book, {
        invoiceNo: 'PAPER-2026-0001',
        issueDate: '2026-02-19',
        sellerName: '出租车公司',
        buyerName: '示例一人科技有限公司（合成演示主体）',
        amountExTaxCents: 10000n,
        taxCents: 0n,
        partyId: p1,
      });

      const arc = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      assert.equal(arc.report.authenticity.ok, true);
      assert.equal(arc.report.integrity.ok, true);
      assert.equal(arc.report.usability.ok, true);
      assert.equal(arc.report.security.ok, true);
      assert.equal(arc.report.counts.xmlOriginals, 1);
      assert.equal(arc.report.counts.paperInvoices, 1);
      assert.equal(arc.report.complianceNotice, ARCHIVE_COMPLIANCE_NOTICE);
      const mdReport = readFileSync(arc.reportPath, 'utf8');
      assert.match(mdReport, /纸质原件/);
      assert.match(mdReport, /PAPER-2026-0001/);

      // Excel CSV has UTF-8 BOM & neutralizes leading '='
      const csv = buildExcelCompatibleCsv(book, 'customers');
      assert.equal(csv.startsWith('\uFEFF'), true);
      assert.match(csv, /'=FORMULA_NAME公司/);

      // Markdown summary contains core sections
      const summaryMd = buildMarkdownSummary(book);
      assert.match(summaryMd, /四数分离与简易利润表/);
      assert.match(summaryMd, /CRM 客户台账与单客户净利/);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('modular MCP filters tools strictly, sets tax_period format description, and keeps human ops excluded', () => {
    const crmOnly = getToolsForModules(parseModulesFlag('crm'));
    assert.ok(crmOnly.every((t) => t.module === 'crm'));
    assert.ok(crmOnly.some((t) => t.name === 'crm_list_customers'));
    assert.equal(crmOnly.some((t) => t.name === 'ledger_get_summary'), false);

    // P2 fix #2: tax_period explicitly documents format
    const taxTool = MCP_TOOLS.find((t) => t.name === 'tax_advise_invoice');
    const taxPeriodProp = ((taxTool?.inputSchema as { properties?: Record<string, { description?: string }> })?.properties?.tax_period);
    assert.match(taxPeriodProp?.description ?? '', /YYYY-Qn/);
    assert.match(taxPeriodProp?.description ?? '', /YYYY-MM/);

    // Forbidden human actions must NEVER exist in MCP_TOOLS
    const allNames = MCP_TOOLS.map((t) => t.name);
    for (const forbidden of [
      'ledger_post_draft',
      'ledger_close_period',
      'ledger_reverse_entry',
      'settlement_allocate',
      'void_draft_human',
      'expense_reimburse_batch',
      'expense_void_batch',
      'archive_generate_official',
    ]) {
      assert.equal(allNames.includes(forbidden), false, `MCP must not expose ${forbidden}`);
    }

    const { dir, book } = makeTempBook();
    try {
      assert.throws(
        () => handleMcpToolCall(book, 'ledger_get_summary', {}, parseModulesFlag('crm')),
        /disabled module/,
      );
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('local 127.0.0.1 UI server blocks bad Host, bad Origin, and missing CSRF token', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-ui-sec-'));
    const srv = await startUiServer({ dataDir: dir, port: 0, openBrowser: false });
    try {
      const req = (pathStr: string, method: string, headers: Record<string, string>, body?: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const r = http.request(
            { hostname: '127.0.0.1', port: srv.port, path: pathStr, method, headers },
            (res) => {
              let data = '';
              res.on('data', (c) => (data += c));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
            },
          );
          r.on('error', reject);
          if (body) r.write(body);
          r.end();
        });

      // 1. Valid local GET works
      const okGet = await req('/', 'GET', { Host: `127.0.0.1:${srv.port}` });
      assert.equal(okGet.status, 200);
      assert.match(okGet.body, /Merid-OPCbot/);

      // 2. DNS rebinding Host rejected
      const badHost = await req('/api/bootstrap', 'GET', { Host: 'evil.example.com' });
      assert.equal(badHost.status, 403);

      // 3. Cross-origin POST rejected
      const badOrigin = await req(
        '/api/customers',
        'POST',
        {
          Host: `127.0.0.1:${srv.port}`,
          Origin: 'http://evil.example.com',
          'X-OPC-CSRF': srv.csrfToken,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ name: 'hack' }),
      );
      assert.equal(badOrigin.status, 403);

      // 4. Missing CSRF rejected
      const noCsrf = await req(
        '/api/customers',
        'POST',
        { Host: `127.0.0.1:${srv.port}`, 'Content-Type': 'application/json' },
        JSON.stringify({ name: 'no-csrf' }),
      );
      assert.equal(noCsrf.status, 403);

      // 5. Valid POST with CSRF succeeds
      const okPost = await req(
        '/api/customers',
        'POST',
        {
          Host: `127.0.0.1:${srv.port}`,
          Origin: `http://127.0.0.1:${srv.port}`,
          'X-OPC-CSRF': srv.csrfToken,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ name: '合法本地客户' }),
      );
      assert.equal(okPost.status, 201);

      // 6. Boss-friendly plain-language HTML & bootstrap contract present
      assert.match(okGet.body, /待老板确认/);
      assert.match(okGet.body, /查看专业会计分录（给代账\/会计看）/);
      assert.match(okGet.body, /封存本季账本/);
      const boot = await req('/api/bootstrap', 'GET', { Host: `127.0.0.1:${srv.port}` });
      assert.equal(boot.status, 200);
      const bootJson = JSON.parse(boot.body);
      assert.ok(Array.isArray(bootJson.enrichedDrafts));
      assert.ok(Array.isArray(bootJson.pendingAllocations));
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records append-only human-AI understanding traces, links MCP draft writes, prevents mutation, and exports formula-safe CSV/MD', () => {
    const { dir, book } = makeTempBook();
    try {
      const p1 = createCustomer(book, { name: '星澜数智工作室', source: 'human' });
      const trace = recordInteractionTrace(book, {
        sourceAgent: 'opc-cfo',
        userPrompt: '=星澜数智到账 2 万，昨天打车 120 算他们项目里',
        aiUnderstanding: '登记收到星澜数智 ¥20,000.00 并归集打车费 ¥120.00 到该项目待老板确认',
        moduleChanges: [
          {
            moduleName: 'CRM',
            targetType: 'party',
            targetId: p1,
            actionLabel: '定位客户',
            beforeValue: null,
            afterValue: '星澜数智工作室',
            status: '已写入',
          },
        ],
      });

      // DB append-only triggers must block UPDATE / DELETE on both trace tables
      assert.throws(
        () => book.db.prepare(`UPDATE ai_interaction_traces SET ai_understanding = 'tampered' WHERE id = ?`).run(trace.id),
        /append-only/,
      );
      assert.throws(
        () => book.db.prepare(`DELETE FROM ai_interaction_traces WHERE id = ?`).run(trace.id),
        /append-only/,
      );
      assert.throws(
        () => book.db.prepare(`DELETE FROM ai_trace_changes WHERE trace_id = ?`).run(trace.id),
        /append-only/,
      );

      // MCP write tool with trace_id automatically appends linked module change!
      const draftRes = handleMcpToolCall(book, 'ledger_create_draft', {
        period: '2026-Q1',
        entry_date: '2026-02-20',
        description: '收到星澜数智 2 万',
        source_type: 'manual_test',
        source_id: 'trc_test_01',
        source_event: 'receipt',
        party_id: p1,
        lines: [
          { account_code: '1002', amount_yuan_signed: '20000.00' },
          { account_code: '1122', amount_yuan_signed: '-20000.00' },
        ],
        trace_id: trace.id,
      }) as { entryId: string; traceId: string };
      assert.equal(draftRes.traceId, trace.id);

      const loaded = listInteractionTraces(book);
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0]!.moduleChanges.length, 2);
      assert.equal(loaded[0]!.moduleChanges[1]!.moduleName, 'ERP');
      assert.equal(loaded[0]!.moduleChanges[1]!.status, '待老板确认');

      // audit_log MUST NOT leak raw user_prompt!
      const logs = book.db.prepare(`SELECT detail_json FROM audit_log WHERE event_type = 'ai_trace_recorded'`).all() as Array<{ detail_json: string }>;
      assert.equal(logs.length, 1);
      assert.equal(logs[0]!.detail_json.includes('打车 120'), false);

      // Formula-safe CSV & Markdown exports
      const csv = buildTracesCsv(book);
      assert.equal(csv.startsWith('\uFEFF'), true);
      assert.match(csv, /'=星澜数智到账/);
      const md = buildTracesMarkdown(book);
      assert.match(md, /AI 人机理解对照轨迹报告/);
      assert.match(md, /星澜数智到账 2 万/);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ZCode rework regressions: cross-channel dedup, red-invoice guard, Header-sibling XML, seller auto-direction, human-cleared lock, BOM SHA-256, period guard & MCP audit actor', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-rework-'));
    const book = openBook(dir);
    try {
      seedDefaultAccounts(book);
      // 1. Missing company_profile warns clearly instead of silent skip
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const noProfileRes = ingestXmlUpload(book, {
        originalFilename: 'cloud-noprofile.xml',
        xmlBuffer: cloudXml,
        sourceChannel: 'manual_upload',
      });
      assert.match(noProfileRes.notice, /尚未设置本公司开票抬头与税号/);

      // 2. Cross-channel dedup: paper entry with same invoice number MUST be blocked
      assert.throws(
        () =>
          recordManualPaperExpenseInvoice(book, {
            invoiceNo: '26312000000000002088',
            issueDate: '2026-02-12',
            sellerName: '重复测试',
            buyerName: '示例一人科技有限公司（合成演示主体）',
            amountExTaxCents: 300000n,
            taxCents: 18000n,
          }),
        /跨通道重复登记/,
      );

      // Set company profile for direction & title tests
      upsertCompanyProfile(book, {
        legalName: '示例一人科技有限公司（合成演示主体）',
        taxId: '91000000DEMO0001X1',
        taxpayerType: 'small_scale',
        filingCycle: 'quarterly',
      });

      // 3. Header-sibling XML (BasicInformation sibling of Header) + seller-matches-company auto-direction -> einvoice_out
      const siblingXml = `<?xml version="1.0" encoding="UTF-8"?>
<EInvoiceData>
  <Header><EIid>26318888000000007777</EIid></Header>
  <BasicInformation>
    <IssueTime>2026-12-20 12:00:00</IssueTime>
    <GeneralOrSpecialVAT>普通发票</GeneralOrSpecialVAT>
    <TotalAmWithoutTax>200.00</TotalAmWithoutTax>
    <TotalTaxAm>2.00</TotalTaxAm>
    <TotalTax-includedAmount>202.00</TotalTax-includedAmount>
  </BasicInformation>
  <SellerInformation>
    <SellerName>示例一人科技有限公司（合成演示主体）</SellerName>
    <SellerIdNum>91000000DEMO0001X1</SellerIdNum>
  </SellerInformation>
  <BuyerInformation>
    <BuyerName>某客户公司</BuyerName>
    <BuyerIdNum>91000000CUST0001X1</BuyerIdNum>
  </BuyerInformation>
</EInvoiceData>`;
      const parsedSib = parseWhitelistedEInvoiceXml(siblingXml);
      assert.equal(parsedSib.invoiceNo, '26318888000000007777');
      assert.equal(parsedSib.issueDate, '2026-12-20');
      const sibIngest = ingestXmlUpload(book, {
        originalFilename: 'sibling.xml',
        xmlBuffer: Buffer.from(siblingXml, 'utf8'),
        sourceChannel: 'manual_upload',
      });
      const sibDoc = book.db.prepare(`SELECT doc_type FROM documents WHERE id = ?`).get(sibIngest.documentId) as { doc_type: string };
      assert.equal(sibDoc.doc_type, 'einvoice_out');

      // 4. Red invoice blocked from expense batch whitelist
      const redXml = `<?xml version="1.0" encoding="UTF-8"?>
<EInvoice>
  <SpecVersion>CN-EINV-XML-V1</SpecVersion>
  <InvoiceNo>26318888000000006666</InvoiceNo>
  <Direction>in</Direction>
  <InvoiceKind>red_normal</InvoiceKind>
  <RelatedBlueInvoiceNo>26312000000000002088</RelatedBlueInvoiceNo>
  <IssueDate>2026-12-21</IssueDate>
  <Currency>CNY</Currency>
  <Seller><Name>供应商</Name><TaxId>91000000SUPP0001X1</TaxId></Seller>
  <Buyer><Name>示例一人科技有限公司（合成演示主体）</Name><TaxId>91000000DEMO0001X1</TaxId></Buyer>
  <Totals><AmountExTax>-100.00</AmountExTax><TaxAmount>-6.00</TaxAmount><AmountIncTax>-106.00</AmountIncTax></Totals>
  <Items><Item><Name>服务冲红</Name><AmountExTax>-100.00</AmountExTax><TaxRate>0.06</TaxRate><TaxAmount>-6.00</TaxAmount><AmountIncTax>-106.00</AmountIncTax><TaxTreatment>taxable</TaxTreatment></Item></Items>
</EInvoice>`;
      const redIngest = ingestXmlUpload(book, {
        originalFilename: 'red.xml',
        xmlBuffer: Buffer.from(redXml, 'utf8'),
        sourceChannel: 'manual_upload',
      });
      assert.throws(
        () => createExpenseBatchDraft(book, { title: '红票误报', documentIds: [redIngest.documentId] }),
        /不允许作为报销费用/,
      );

      // 5. Reimburse date/period pre-validation returns clear Chinese error & keeps batch draft!
      ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
      const batch = createExpenseBatchDraft(book, {
        title: '跨季测试费用包',
        documentIds: [noProfileRes.documentId],
      });
      const confirm = issueHumanConfirmation({
        actorId: 'owner',
        authContext: 'human_test_harness',
        expectedDraftVersion: 1n,
      });
      assert.throws(
        () => reimburseExpenseBatchHuman(book, { batchId: batch.batchId, period: '2026-Q1', entryDate: '2026-12-26' }, confirm),
        /不在所选期间/,
      );
      const batchRow = book.db.prepare(`SELECT status FROM expense_batches WHERE id = ?`).get(batch.batchId) as { status: string };
      assert.equal(batchRow.status, 'draft');

      // 6. Human-cleared field stays locked against AI overwrite
      const p1 = createCustomer(book, { name: '清空锁测试客户', contactPhone: '13900001111', source: 'human' });
      updateCustomerField(book, { partyId: p1, fieldName: 'contact_phone', value: '', source: 'human' });
      const aiWrite = updateCustomerField(book, { partyId: p1, fieldName: 'contact_phone', value: '13899990000', source: 'ai' });
      assert.equal(aiWrite.relation, 'conflict');
      assert.equal(aiWrite.applied, false);

      // 7. MCP contract_create_draft records actor_kind = 'mcp_tool'
      const mcpCtr = handleMcpToolCall(book, 'contract_create_draft', {
        party_id: p1,
        title: 'MCP 合同',
        contract_amount_yuan: '5000.00',
        milestones: [{ title: '一期', amount_yuan: '5000.00' }],
      }) as { contractId: string };
      const ctrLog = book.db
        .prepare(`SELECT actor_kind, actor_id FROM audit_log WHERE event_type = 'contract_created' AND target_id = ?`)
        .get(mcpCtr.contractId) as { actor_kind: string; actor_id: string };
      assert.equal(ctrLog.actor_kind, 'mcp_tool');
      assert.equal(ctrLog.actor_id, 'mcp_stdio');

      // 8. UI server: favicon 204, Sec-Fetch-Site cross-site 403, BOM base64 byte-exact upload!
      const srv = await startUiServer({ dataDir: dir, port: 0, openBrowser: false });
      try {
        const bomXml = Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from(
            readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-mismatch-title.xml'), 'utf8'),
            'utf8',
          ),
        ]);
        const doReq = (pathStr: string, method: string, headers: Record<string, string>, body?: string) =>
          new Promise<{ status: number; body: string }>((resolve, reject) => {
            const r = http.request({ hostname: '127.0.0.1', port: srv.port, path: pathStr, method, headers }, (res) => {
              let data = '';
              res.on('data', (c) => (data += c));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
            });
            r.on('error', reject);
            if (body) r.write(body);
            r.end();
          });

        const fav = await doReq('/favicon.ico', 'GET', { Host: `127.0.0.1:${srv.port}` });
        assert.equal(fav.status, 204);

        const crossSite = await doReq(
          '/api/customers',
          'POST',
          {
            Host: `127.0.0.1:${srv.port}`,
            'Sec-Fetch-Site': 'cross-site',
            'X-OPC-CSRF': srv.csrfToken,
            'Content-Type': 'application/json',
          },
          JSON.stringify({ name: 'bad' }),
        );
        assert.equal(crossSite.status, 403);

        const up = await doReq(
          '/api/invoices/upload-xml',
          'POST',
          {
            Host: `127.0.0.1:${srv.port}`,
            Origin: `http://127.0.0.1:${srv.port}`,
            'X-OPC-CSRF': srv.csrfToken,
            'Content-Type': 'application/json',
          },
          JSON.stringify({ filename: 'bom.xml', xmlBase64: bomXml.toString('base64') }),
        );
        assert.equal(up.status, 200);
        const upJson = JSON.parse(up.body) as { sha256: string; documentId: string };
        const { createHash } = await import('node:crypto');
        assert.equal(upJson.sha256, createHash('sha256').update(bomXml).digest('hex'));

        // UI Shift-Left contract check: plain-language preview & collapsed details
        const html = await doReq('/', 'GET', { Host: `127.0.0.1:${srv.port}` });
        assert.match(html.body, /点一次|点完后/);
        assert.match(html.body, /<details class="pro-details">/);
      } finally {
        await srv.close();
      }
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Final OPC polish: whitelisted inbox dir boundary, 1-click reimburse+post, clean undo/void unbind, conflict isolation, review dedup, business-month archive & Chinese CSV labels', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-final-polish-'));
    const outsideDir = path.join(dir, 'outside-secret');
    const book = openBook(dir);
    try {
      seedDefaultAccounts(book);
      ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
      upsertCompanyProfile(book, {
        legalName: '示例一人科技有限公司（合成演示主体）',
        taxId: '91000000DEMO0001X1',
        taxpayerType: 'small_scale',
        filingCycle: 'quarterly',
      });

      // 1. Whitelisted inbox directory & traversal rejection
      assert.throws(() => scanWhitelistedInboxDir(book), /尚未配置白名单收票文件夹/);
      setWhitelistedInboxDir(book, path.join(dir, 'mail-inbox'));
      assert.throws(() => scanWhitelistedInboxDir(book, '../outside'), /越界拦截/);
      assert.throws(() => scanWhitelistedInboxDir(book, path.resolve(outsideDir)), /越界拦截/);
      writeFileSync(
        path.join(dir, 'mail-inbox', 'cloud.xml'),
        readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml')),
      );
      const scanRes = handleMcpToolCall(book, 'expense_scan_inbox_dir', {}) as { ingested: number };
      assert.equal(scanRes.ingested, 1);

      // 2. Conflict upload MUST NOT corrupt existing valid/ingested invoice!
      const cloudValid = listInvoices(book).find((i) => i.invoiceNo === '26312000000000002088')!;
      assert.equal(cloudValid.status, 'ingested');
      const tampered = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'), 'utf8')
        .replaceAll('>3000.00<', '>9000.00<')
        .replaceAll('>180.00<', '>540.00<')
        .replaceAll('>3180.00<', '>9540.00<');
      const conflictRes = ingestXmlUpload(book, {
        originalFilename: 'conflict.xml',
        xmlBuffer: Buffer.from(tampered, 'utf8'),
        sourceChannel: 'manual_upload',
      });
      assert.equal(conflictRes.status, 'exception');
      assert.notEqual(conflictRes.documentId, cloudValid.id);
      const stillValid = listInvoices(book).find((i) => i.id === cloudValid.id)!;
      assert.equal(stillValid.status, 'ingested');
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      removeExceptionDocumentHuman(book, conflictRes.documentId, confirm);

      // 3. 1-click reimburse + post!
      const p1 = createCustomer(book, { name: '一击报销客户', source: 'human' });
      const batch = createExpenseBatchDraft(book, {
        title: '云算力1键报销',
        documentIds: [cloudValid.id],
        partyId: p1,
      });
      const oneClick = reimburseAndPostExpenseBatchHuman(
        book,
        { batchId: batch.batchId, period: '2026-Q1', entryDate: '2026-02-14' },
        confirm,
      );
      const jeRow = book.db.prepare(`SELECT status FROM journal_entries WHERE id = ?`).get(oneClick.erpEntryId) as { status: string };
      assert.equal(jeRow.status, 'posted');
      const profit = getCustomerProfitSummary(book, p1);
      assert.equal(profit.reimbursedExpenseIncTaxYuan, '3180.00');

      // 4. Title-mismatch invoice requires explicit acknowledgeTitleMismatch flag!
      const badTitle = ingestXmlUpload(book, {
        originalFilename: 'bad-title.xml',
        xmlBuffer: readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-mismatch-title.xml')),
        sourceChannel: 'manual_upload',
      });
      const mmBatch = createExpenseBatchDraft(book, {
        title: '抬头不符测试',
        documentIds: [badTitle.documentId],
        partyId: p1,
      });
      assert.throws(
        () => reimburseAndPostExpenseBatchHuman(book, { batchId: mmBatch.batchId, period: '2026-Q1', entryDate: '2026-02-15' }, confirm),
        /购买方抬头与本公司不符/,
      );

      // 5. Legacy/CLI draft void unbinds expense_batches.erp_entry_id without FK error!
      const legacyDraft = createDraftEntry(book, {
        period: '2026-Q1',
        entryDate: '2026-02-16',
        description: '历史报销草稿',
        sourceType: 'manual',
        sourceId: 'legacy_1',
        sourceEvent: 'evt',
        lines: [
          { accountCode: '6602', amountCents: 10000n },
          { accountCode: '1002', amountCents: -10000n },
        ],
      });
      book.db.prepare(`UPDATE expense_batches SET erp_entry_id = ? WHERE id = ?`).run(legacyDraft.entryId, mmBatch.batchId);
      voidDraftEntryHuman(book, { entryId: legacyDraft.entryId, reason: '清理历史草稿' }, confirm);

      // 6. Contract repeated legal/IP review replaces instead of duplicating findings!
      const ctr = createContractWithMilestones(book, {
        partyId: p1,
        title: '重复审查测试合同',
        contractAmountCents: 5000000n,
      });
      const txt = readFileSync(path.join(FIXTURES_DIR, 'synthetic-contract-small-scale.txt'), 'utf8');
      legalReviewContract(book, { contractId: ctr, contractText: txt });
      const firstCount = getContractDetail(book, ctr).findings.filter((f) => f.agentDomain === 'legal').length;
      legalReviewContract(book, { contractId: ctr, contractText: txt });
      const secondCount = getContractDetail(book, ctr).findings.filter((f) => f.agentDomain === 'legal').length;
      assert.equal(secondCount, firstCount);

      // 7. Malformed XML placeholder does NOT appear as valid invoice in CSV; CSV uses Chinese labels
      ingestXmlUpload(book, {
        originalFilename: 'malformed.xml',
        xmlBuffer: Buffer.from('<bad><xml', 'utf8'),
        sourceChannel: 'manual_upload',
      });
      const invCsv = buildExcelCompatibleCsv(book, 'invoices');
      assert.equal(invCsv.includes('malformed'), false);
      assert.match(invCsv, /支出票（进项）/);
      assert.match(invCsv, /已报销/);

      // 8. Monthly archive groups business-date month & matches audit logs
      const arc = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      assert.ok(arc.report.counts.expenseBatches >= 1);
      assert.ok(arc.report.counts.auditLogs >= 1);

      // 9. ledger_create_draft rejects mismatched period & entry_date cleanly
      assert.throws(
        () =>
          createDraftEntry(book, {
            period: '2026-Q1',
            entryDate: '2026-12-26',
            description: '错期草稿',
            sourceType: 'manual',
            sourceId: 'bad_period',
            sourceEvent: 'e1',
            lines: [
              { accountCode: '6602', amountCents: 100n },
              { accountCode: '1002', amountCents: -100n },
            ],
          }),
        /不在会计期/,
      );
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P2-1/P2-2/P3 regressions: single-txn atomic rollback, legacy reimbursed draft void unbind, Chinese XML error & file cleanup', () => {
    const { dir, book } = makeTempBook();
    try {
      seedDefaultAccounts(book);
      ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
      upsertCompanyProfile(book, {
        legalName: '示例一人科技有限公司（合成演示主体）',
        taxId: '91000000DEMO0001X1',
        taxpayerType: 'small_scale',
        filingCycle: 'quarterly',
      });
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });

      // P2-1: Simulate failure strictly between batch update and journal posting -> ENTIRE transaction MUST roll back!
      const cloud = ingestXmlUpload(book, {
        originalFilename: 'cloud.xml',
        xmlBuffer: readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml')),
        sourceChannel: 'manual_upload',
      });
      const atomicBatch = createExpenseBatchDraft(book, { title: '原子回滚测试', documentIds: [cloud.documentId] });
      book.db.exec(`
        CREATE TRIGGER test_fail_post BEFORE UPDATE OF status ON journal_entries
        WHEN NEW.status = 'posted'
        BEGIN
          SELECT RAISE(ABORT, 'simulated_post_failure');
        END;
      `);
      assert.throws(
        () => reimburseAndPostExpenseBatchHuman(book, { batchId: atomicBatch.batchId, period: '2026-Q1', entryDate: '2026-02-14' }, confirm),
        /simulated_post_failure/,
      );
      const batchAfterFail = book.db
        .prepare(`SELECT status, erp_entry_id FROM expense_batches WHERE id = ?`)
        .get(atomicBatch.batchId) as { status: string; erp_entry_id: string | null };
      assert.equal(batchAfterFail.status, 'draft');
      assert.equal(batchAfterFail.erp_entry_id, null);
      const docAfterFail = book.db
        .prepare(`SELECT status FROM documents WHERE id = ?`)
        .get(cloud.documentId) as { status: string };
      assert.equal(docAfterFail.status, 'ingested');
      const jeCntAfterFail = Number(
        (book.db.prepare(`SELECT COUNT(*) AS c FROM journal_entries`).get() as { c: bigint }).c,
      );
      assert.equal(jeCntAfterFail, 0);
      book.db.exec(`DROP TRIGGER test_fail_post;`);

      // P2-2: Real legacy two-step path creates status='reimbursed' batch linked to unposted draft -> voidDraftEntryHuman unbinds cleanly!
      const twoStep = reimburseExpenseBatchHuman(
        book,
        { batchId: atomicBatch.batchId, period: '2026-Q1', entryDate: '2026-02-14' },
        confirm,
      );
      const batchTwoStep = book.db
        .prepare(`SELECT status, erp_entry_id FROM expense_batches WHERE id = ?`)
        .get(atomicBatch.batchId) as { status: string; erp_entry_id: string | null };
      assert.equal(batchTwoStep.status, 'reimbursed');
      assert.equal(batchTwoStep.erp_entry_id, twoStep.erpEntryId);

      const voided = voidDraftEntryHuman(book, { entryId: twoStep.erpEntryId, reason: '作废旧二步报销草稿' }, confirm);
      assert.equal(voided.voided, true);
      const batchAfterVoid = book.db
        .prepare(`SELECT erp_entry_id FROM expense_batches WHERE id = ?`)
        .get(atomicBatch.batchId) as { erp_entry_id: string | null };
      assert.equal(batchAfterVoid.erp_entry_id, null);

      // P3: Bad XML stores plain Chinese reason AND removeExceptionDocumentHuman cleans up orphaned files on disk!
      const badRes = ingestXmlUpload(book, {
        originalFilename: 'broken.xml',
        xmlBuffer: Buffer.from('<bad><unclosed', 'utf8'),
        sourceChannel: 'manual_upload',
      });
      assert.equal(badRes.status, 'exception');
      assert.match(badRes.exceptionReason ?? '', /XML 标签未闭合/);
      const art = book.db
        .prepare(`SELECT stored_rel_path FROM document_artifacts WHERE document_id = ?`)
        .get(badRes.documentId) as { stored_rel_path: string };
      const artAbs = path.join(dir, art.stored_rel_path);
      assert.equal(existsSync(artAbs), true);
      const imp = book.db
        .prepare(`SELECT stored_rel_path FROM controlled_imports WHERE id = ?`)
        .get(badRes.importId) as { stored_rel_path: string };
      const impAbs = path.join(dir, imp.stored_rel_path);
      assert.equal(existsSync(impAbs), true);

      const rmOut = removeExceptionDocumentHuman(book, badRes.documentId, confirm);
      assert.ok(rmOut.removedFiles >= 2);
      assert.equal(existsSync(artAbs), false);
      assert.equal(existsSync(impAbs), false);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
