import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupBook, openBook } from '../src/db.js';
import {
  createDraftEntry,
  ensureAccountingPeriod,
  issueHumanConfirmation,
  seedDefaultAccounts,
  upsertCompanyProfile,
} from '../src/ledger.js';
import {
  createExpenseBatchDraft,
  ingestXmlUpload,
  listInvoices,
  reimburseAndPostExpenseBatchHuman,
  reimburseExpenseBatchHuman,
} from '../src/expense.js';
import {
  buildTencentTc3Headers,
  clearVerifierCredentials,
  getCredentialsFilePath,
  getMaskedVerifierSettings,
  listVerificationReceipts,
  maskSecret,
  parseTencentVerifyResponse,
  recordManualOfficialVerificationHuman,
  resetVerifierToOfflineDefault,
  resolveTencentInvoiceKind,
  saveVerifierSettings,
  TencentCloudVerifierProvider,
  validateAllowlistedHttpsUrl,
  verifyInvoiceOnlineHuman,
  VerifierSecurityError,
} from '../src/invoice-verifier.js';
import { generateMonthlyArchive } from '../src/archive.js';
import { buildExcelCompatibleCsv, buildMarkdownSummary } from '../src/export.js';
import { handleMcpToolCall, MCP_TOOLS } from '../src/mcp-stdio.js';
import { startUiServer } from '../src/ui-server.js';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', '..', 'fixtures');

function makeTempBook() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-verify-test-'));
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

function collectFilesRecursively(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFilesRecursively(full));
    else out.push(full);
  }
  return out;
}

describe('SYZ-551: Dual-mode compliant invoice verification, SSRF/leak defense & archive grading', () => {
  it('computes deterministic Tencent Cloud TC3-HMAC-SHA256 signatures matching official algorithm', () => {
    const payload = JSON.stringify({
      InvoiceKind: '08',
      InvoiceNo: '26312000000000002088',
      InvoiceDate: '2026-02-12',
      Amount: '3180.00',
    });
    const timestamp = 1770854400; // 2026-02-12T00:00:00Z
    const signed1 = buildTencentTc3Headers({
      secretId: 'AKIDEXAMPLE1234567890',
      secretKey: 'SECRETEXAMPLE0987654321',
      payload,
      timestamp,
      region: 'ap-guangzhou',
    });
    const signed2 = buildTencentTc3Headers({
      secretId: 'AKIDEXAMPLE1234567890',
      secretKey: 'SECRETEXAMPLE0987654321',
      payload,
      timestamp,
      region: 'ap-guangzhou',
    });
    assert.equal(signed1.signature, signed2.signature);
    assert.equal(signed1.credentialScope, '2026-02-12/ocr/tc3_request');

    // Independently recompute reference TC3 signature
    const hashedPayload = createHash('sha256').update(payload, 'utf8').digest('hex');
    const expectedCanonical =
      'POST\n/\n\n' +
      'content-type:application/json; charset=utf-8\n' +
      'host:ocr.tencentcloudapi.com\n' +
      'x-tc-action:vatinvoiceverifynew\n\n' +
      'content-type;host;x-tc-action\n' +
      hashedPayload;
    assert.equal(signed1.canonicalRequest, expectedCanonical);
    const expectedToSign =
      'TC3-HMAC-SHA256\n' +
      `${timestamp}\n` +
      '2026-02-12/ocr/tc3_request\n' +
      createHash('sha256').update(expectedCanonical, 'utf8').digest('hex');
    const kDate = createHmac('sha256', 'TC3SECRETEXAMPLE0987654321').update('2026-02-12', 'utf8').digest();
    const kService = createHmac('sha256', kDate).update('ocr', 'utf8').digest();
    const kSigning = createHmac('sha256', kService).update('tc3_request', 'utf8').digest();
    const expectedSig = createHmac('sha256', kSigning).update(expectedToSign, 'utf8').digest('hex');
    assert.equal(signed1.signature, expectedSig);
    assert.match(
      signed1.headers.Authorization ?? '',
      new RegExp(`^TC3-HMAC-SHA256 Credential=AKIDEXAMPLE1234567890/2026-02-12/ocr/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=${expectedSig}$`),
    );

    // Non-allowlisted host rejected
    assert.throws(
      () =>
        buildTencentTc3Headers({
          secretId: 'AKID1234',
          secretKey: 'SEC1234',
          payload,
          timestamp,
          host: 'evil.example.com',
        }),
      VerifierSecurityError,
    );
  });

  it('replays official Tencent VatInvoiceVerifyNew schema strictly (IsAbandoned Y/H/HP/HF/N, empty, mismatch, InvoiceMismatch error, non-numeric amount)', () => {
    const req = {
      documentId: 'doc_1',
      invoiceNo: '26312000000000002088',
      invoiceKind: 'special',
      issueDate: '2026-02-12',
      amountExTaxYuan: '3000.00',
      amountIncTaxYuan: '3180.00',
    };

    // Official Tencent InvoiceKind mapping (NO '31'!)
    assert.deepEqual(resolveTencentInvoiceKind('26312000000000002088', 'special'), {
      kindCode: '08',
      isAllDigital: true,
      requiresCheckCode: false,
    });
    assert.deepEqual(resolveTencentInvoiceKind('26312000000000002088', 'normal'), {
      kindCode: '10',
      isAllDigital: true,
      requiresCheckCode: false,
    });
    assert.deepEqual(resolveTencentInvoiceKind('04138864', 'special'), {
      kindCode: '01',
      isAllDigital: false,
      requiresCheckCode: false,
    });
    assert.deepEqual(resolveTencentInvoiceKind('04138864', 'normal'), {
      kindCode: '04',
      isAllDigital: false,
      requiresCheckCode: true,
    });

    // Official Tencent Response.Invoice schema replay
    assert.equal(
      parseTencentVerifyResponse(
        {
          Response: {
            Invoice: {
              Number: '26312000000000002088',
              Date: '2026-02-12',
              AmountWithoutTax: '3000.00',
              AmountWithTax: '3180.00',
              IsAbandoned: 'N',
            },
            RequestId: 'req-ok',
          },
        },
        req,
      ).state,
      'valid',
    );
    assert.equal(
      parseTencentVerifyResponse(
        {
          Response: {
            Invoice: {
              Number: '26312000000000002088',
              Date: '2026-02-12',
              AmountWithoutTax: '3000.00',
              AmountWithTax: '3180.00',
              IsAbandoned: 'Y',
            },
          },
        },
        req,
      ).state,
      'cancelled',
    );
    for (const redCode of ['H', 'HP', 'HF']) {
      assert.equal(
        parseTencentVerifyResponse(
          {
            Response: {
              Invoice: {
                Number: '26312000000000002088',
                Date: '2026-02-12',
                AmountWithoutTax: '3000.00',
                IsAbandoned: redCode,
              },
            },
          },
          req,
        ).state,
        'red_flushed',
      );
    }

    // Empty / missing evidence MUST return 'error' (never fake 'valid'!)
    assert.equal(parseTencentVerifyResponse({ Response: {} }, req).state, 'error');
    assert.equal(parseTencentVerifyResponse({ Response: { Invoice: {} } }, req).state, 'error');
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithoutTax: '3000.00' } } },
        req,
      ).state,
      'error',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithoutTax: '3000.00', IsAbandoned: 'UNKNOWN' } } },
        req,
      ).state,
      'error',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Date: '2026-02-12', AmountWithoutTax: '3000.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'error',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', AmountWithoutTax: '3000.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'error',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', IsAbandoned: 'N' } } },
        req,
      ).state,
      'error',
    );

    // Mismatch cases: number, date, amount, and official FailedOperation.InvoiceMismatch
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26319999999999999999', Date: '2026-02-12', AmountWithoutTax: '3000.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'mismatch',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-13', AmountWithoutTax: '3000.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'mismatch',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithoutTax: '9999.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'mismatch',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithTax: '3181.00', IsAbandoned: 'N' } } },
        req,
      ).state,
      'mismatch',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Error: { Code: 'FailedOperation.InvoiceMismatch', Message: '发票数据不一致' } } },
        req,
      ).state,
      'mismatch',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Error: { Code: 'InvalidParameterValue', Message: 'CheckCode is required' } } },
        req,
      ).state,
      'error',
    );

    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithoutTax: 'abc', IsAbandoned: 'N' } } },
        req,
      ).state,
      'error',
    );
    assert.equal(
      parseTencentVerifyResponse(
        { Response: { Invoice: { Number: '26312000000000002088', Date: '2026-02-12', AmountWithTax: 'NaN', IsAbandoned: 'N' } } },
        req,
      ).state,
      'error',
    );
  });

  it('requires CheckCode for 8-digit normal invoices and protects terminal cancelled/red_flushed state from network errors & races', async () => {
    const tcProvider = new TencentCloudVerifierProvider({ secretId: 'AKIDTEST1234', secretKey: 'SECRETTEST5678' });
    // 8-digit normal without CheckCode rejected cleanly
    await assert.rejects(
      () =>
        tcProvider.verify(
          {
            documentId: 'd_trad',
            invoiceNo: '04138864',
            invoiceKind: 'normal',
            issueDate: '2026-02-12',
            amountExTaxYuan: '100.00',
            amountIncTaxYuan: '101.00',
          },
          (async () => {
            throw new Error('fetch must not be called');
          }) as typeof fetch,
        ),
      /6 位校验码/,
    );

    // 20-digit all-digital sends InvoiceKind='08' (special) or '10' (normal), never '31'
    let capturedBody: Record<string, string> = {};
    await tcProvider.verify(
      {
        documentId: 'd_dig',
        invoiceNo: '26312000000000002088',
        invoiceKind: 'special',
        issueDate: '2026-02-12',
        amountExTaxYuan: '3000.00',
        amountIncTaxYuan: '3180.00',
      },
      (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            Response: {
              Invoice: {
                Number: '26312000000000002088',
                Date: '2026-02-12',
                AmountWithoutTax: '3000.00',
                AmountWithTax: '3180.00',
                IsAbandoned: 'N',
              },
            },
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    );
    assert.equal(capturedBody.InvoiceKind, '08');
    assert.equal(capturedBody.Amount, '3180.00');

    const { dir, book } = makeTempBook();
    try {
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      saveVerifierSettings(
        dir,
        { mode: 'tencent_cloud', tencentSecretId: 'AKIDDEMO99887766', tencentSecretKey: 'SECRETDEMO11223344' },
        confirm,
      );
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const ing = ingestXmlUpload(book, { originalFilename: 'cloud.xml', xmlBuffer: cloudXml, sourceChannel: 'manual_upload' });

      // 1. Official IsAbandoned='HF' sets terminal red_flushed state
      const rf = await verifyInvoiceOnlineHuman(
        book,
        { documentId: ing.documentId },
        confirm,
        {
          fetchFn: (async () =>
            new Response(
              JSON.stringify({
                Response: {
                  Invoice: {
                    Number: '26312000000000002088',
                    Date: '2026-02-12',
                    AmountWithoutTax: '3000.00',
                    IsAbandoned: 'HF',
                  },
                },
              }),
              { status: 200 },
            )) as typeof fetch,
        },
      );
      assert.equal(rf.state, 'red_flushed');
      assert.equal(listInvoices(book).find((i) => i.id === ing.documentId)?.verifyState, 'red_flushed');

      // 2. Subsequent online verify MUST fail fast before calling fetchFn
      let fetchCalled = false;
      await assert.rejects(
        () =>
          verifyInvoiceOnlineHuman(book, { documentId: ing.documentId }, confirm, {
            fetchFn: (async () => {
              fetchCalled = true;
              throw new Error('timeout');
            }) as typeof fetch,
          }),
        /终态「已红冲」拦截/,
      );
      assert.equal(fetchCalled, false);
      assert.equal(listInvoices(book).find((i) => i.id === ing.documentId)?.verifyState, 'red_flushed');

      // 3. Race defense-in-depth: concurrent in-flight online request throws network error AFTER red_flushed
      const mismatchXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-mismatch-title.xml'));
      const ing2 = ingestXmlUpload(book, { originalFilename: 'hotel.xml', xmlBuffer: mismatchXml, sourceChannel: 'manual_upload' });
      const raceReceipt = await verifyInvoiceOnlineHuman(book, { documentId: ing2.documentId }, confirm, {
        fetchFn: (async () => {
          // Simulate another tab marking it cancelled while this HTTP call is in flight!
          recordManualOfficialVerificationHuman(book, { documentId: ing2.documentId, state: 'cancelled' }, confirm);
          throw new Error('ECONNRESET timeout');
        }) as typeof fetch,
      });
      assert.equal(raceReceipt.state, 'error');
      assert.equal(raceReceipt.terminalPreserved, true);
      const afterRace = listInvoices(book).find((i) => i.id === ing2.documentId)!;
      assert.equal(afterRace.verifyState, 'cancelled'); // NOT overwritten by timeout!
      assert.equal(afterRace.verificationStatus, 'failed');

      // 4. Explicit human manual confirmation CAN override terminal state with clear audit trail
      const override = recordManualOfficialVerificationHuman(
        book,
        { documentId: ing2.documentId, state: 'valid', note: '人工复核误标解除' },
        confirm,
      );
      assert.match(override.summary, /人工显式解除\/变更终态/);
      assert.equal(listInvoices(book).find((i) => i.id === ing2.documentId)?.verifyState, 'valid');
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks SSRF URLs, private IPs, HTTP, custom ports, custom setting URLs, and 302 redirects', async () => {
    // Allowlisted hosts pass
    assert.equal(validateAllowlistedHttpsUrl('https://ocr.tencentcloudapi.com/', 'tencent_cloud').hostname, 'ocr.tencentcloudapi.com');

    // Bad URLs rejected
    for (const bad of [
      'http://ocr.tencentcloudapi.com/',
      'https://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'https://localhost/',
      'https://[::1]/',
      'https://ocr.tencentcloudapi.com:8443/',
      'https://user:pass@ocr.tencentcloudapi.com/',
      'https://evil.example.com/',
    ]) {
      assert.throws(() => validateAllowlistedHttpsUrl(bad, 'tencent_cloud'), VerifierSecurityError);
    }

    // Redirect response MUST be blocked immediately with manual redirect mode
    const tcProvider = new TencentCloudVerifierProvider({ secretId: 'AKIDTEST1234', secretKey: 'SECRETTEST5678' });
    let capturedRedirect: RequestRedirect | undefined;
    await assert.rejects(
      () =>
        tcProvider.verify(
          {
            documentId: 'd1',
            invoiceNo: '26312000000000002088',
            invoiceKind: 'special',
            issueDate: '2026-02-12',
            amountExTaxYuan: '3000.00',
            amountIncTaxYuan: '3180.00',
          },
          (async (_url, init) => {
            capturedRedirect = init?.redirect;
            return new Response('', {
              status: 302,
              headers: { location: 'http://169.254.169.254/latest/meta-data/' },
            });
          }) as typeof fetch,
        ),
      /禁止跟随重定向/,
    );
    assert.equal(capturedRedirect, 'manual');

    // Reject customUrl / baseUrl injection and parked aliyun_market mode in settings
    const { dir, book } = makeTempBook();
    try {
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      assert.throws(
        () => saveVerifierSettings(dir, { mode: 'tencent_cloud', customUrl: 'https://evil.example.com' }, confirm),
        VerifierSecurityError,
      );
      assert.throws(
        () => saveVerifierSettings(dir, { mode: 'aliyun_market' }, confirm),
        /不支持的查验模式/,
      );
      assert.throws(
        () => saveVerifierSettings(dir, { mode: 'tencent_cloud', aliyunAppCode: 'APPCODE1234' }, confirm),
        VerifierSecurityError,
      );
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('masks secrets, scrubs errors, and ensures zero credential leakage in SQLite, CSV, MD, archive, and backup', async () => {
    assert.equal(maskSecret('AKID98765432101234'), 'AKID****1234');
    assert.equal(maskSecret('123456789'), '12****89');
    assert.equal(maskSecret('short'), '*****');
    assert.equal(maskSecret(''), '');

    const { dir, book } = makeTempBook();
    const backupDir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-verify-bak-'));
    try {
      const rawId = 'AKIDSUPERSECRETID9988';
      const rawKey = 'TENCENTULTRASECRETKEY7766';
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });

      const masked = saveVerifierSettings(
        dir,
        { mode: 'tencent_cloud', tencentSecretId: rawId, tencentSecretKey: rawKey },
        confirm,
      );
      assert.equal(masked.configured, true);
      assert.equal(masked.tencentSecretIdMasked, 'AKID****9988');
      assert.equal(masked.tencentSecretKeyMasked, 'TENC****7766');
      assert.equal(JSON.stringify(masked).includes(rawId), false);
      assert.equal(JSON.stringify(masked).includes(rawKey), false);
      assert.equal(existsSync(getCredentialsFilePath(dir)), true);

      // Ingest cloud invoice & run online verify with an error echoing the raw key -> MUST scrub & NOT fake verified!
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const ing = ingestXmlUpload(book, {
        originalFilename: 'cloud.xml',
        xmlBuffer: cloudXml,
        sourceChannel: 'manual_upload',
      });

      const errReceipt = await verifyInvoiceOnlineHuman(
        book,
        { documentId: ing.documentId },
        confirm,
        {
          fetchFn: (async () => {
            throw new Error(`network failure leaking ${rawKey} and ${rawId}`);
          }) as typeof fetch,
        },
      );
      assert.equal(errReceipt.state, 'error');
      assert.equal(errReceipt.summary.includes(rawKey), false);
      assert.equal(errReceipt.summary.includes(rawId), false);
      assert.match(errReceipt.summary, /\[REDACTED\]/);

      const afterErr = listInvoices(book).find((i) => i.id === ing.documentId)!;
      assert.equal(afterErr.verifyState, 'error');
      assert.equal(afterErr.verificationStatus, 'unverified'); // NEVER fabricated verified!

      // Check SQLite, CSV, Markdown, Archive bundle, Backup contain ZERO secret strings
      const sqliteText = readFileSync(book.dbPath).toString('latin1');
      assert.equal(sqliteText.includes(rawId), false);
      assert.equal(sqliteText.includes(rawKey), false);

      const invCsv = buildExcelCompatibleCsv(book, 'invoices');
      assert.equal(invCsv.includes(rawId), false);
      assert.equal(invCsv.includes(rawKey), false);

      const md = buildMarkdownSummary(book);
      assert.equal(md.includes(rawId), false);
      assert.equal(md.includes(rawKey), false);

      const arc = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      for (const f of collectFilesRecursively(arc.bundleDir)) {
        const content = readFileSync(f, 'utf8');
        assert.equal(content.includes(rawId), false, `secret id leaked in archive file ${f}`);
        assert.equal(content.includes(rawKey), false, `secret key leaked in archive file ${f}`);
      }

      await backupBook(book, backupDir);
      for (const f of collectFilesRecursively(backupDir)) {
        const content = readFileSync(f).toString('latin1');
        assert.equal(content.includes(rawId), false, `secret id leaked in backup file ${f}`);
        assert.equal(content.includes(rawKey), false, `secret key leaked in backup file ${f}`);
      }

      // Reset switches mode back to disabled while PRESERVING saved credentials!
      const reset = resetVerifierToOfflineDefault(dir, confirm);
      assert.equal(reset.mode, 'disabled');
      assert.equal(reset.configured, false);
      assert.equal(reset.hasTencentSecretId, true);
      assert.equal(reset.hasTencentSecretKey, true);
      assert.equal(existsSync(getCredentialsFilePath(dir)), true);

      // Clear DELETES the credentials file completely
      const cleared = clearVerifierCredentials(dir, confirm);
      assert.equal(cleared.mode, 'disabled');
      assert.equal(cleared.configured, false);
      assert.equal(cleared.hasTencentSecretId, false);
      assert.equal(existsSync(getCredentialsFilePath(dir)), false);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    }
  });

  it('enforces cancelled/red_flushed hard block across batch creation and reimbursement, and grades archive authenticity', async () => {
    const { dir, book } = makeTempBook();
    try {
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const mismatchXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-mismatch-title.xml'));
      const inv1 = ingestXmlUpload(book, { originalFilename: 'cloud.xml', xmlBuffer: cloudXml, sourceChannel: 'manual_upload' });
      const inv2 = ingestXmlUpload(book, { originalFilename: 'hotel.xml', xmlBuffer: mismatchXml, sourceChannel: 'manual_upload' });

      // Stage 1: Before any verification -> archive authenticity is graded 'hash_only' with N=2 warning
      const arcUnverified = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      assert.equal(arcUnverified.report.authenticity.ok, true);
      assert.equal(arcUnverified.report.authenticity.verificationLevel, 'hash_only');
      assert.equal(arcUnverified.report.authenticity.unverifiedElectronicCount, 2);
      assert.match(arcUnverified.report.authenticity.detail, /仅完成本地 SHA-256 防篡改自检，尚有 2 张未做来源验真/);

      // Stage 2: Manual official verification marks BOTH valid -> 'verified_full'!
      const r1 = recordManualOfficialVerificationHuman(book, { documentId: inv1.documentId, state: 'valid', note: '官网核验一致' }, confirm);
      recordManualOfficialVerificationHuman(book, { documentId: inv2.documentId, state: 'valid' }, confirm);
      assert.equal(r1.channel, 'manual_official');

      // Append-only trigger blocks tampering/deletion of receipts
      assert.throws(
        () => book.db.prepare(`UPDATE invoice_verification_receipts SET state = 'error' WHERE id = ?`).run(r1.id),
        /append-only/,
      );
      assert.throws(
        () => book.db.prepare(`DELETE FROM invoice_verification_receipts WHERE id = ?`).run(r1.id),
        /append-only/,
      );

      const arcFull = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      assert.equal(arcFull.report.authenticity.ok, true);
      assert.equal(arcFull.report.authenticity.verificationLevel, 'verified_full');
      assert.equal(arcFull.report.authenticity.verifiedElectronicCount, 2);
      assert.equal(arcFull.report.counts.verificationReceipts, 2);
      assert.match(arcFull.report.authenticity.detail, /通过（已完成来源查验 \+ SHA-256 防篡改校验/);
      const receiptsFile = path.join(arcFull.bundleDir, '02_einvoice_xml', 'verification_receipts.json');
      assert.equal(existsSync(receiptsFile), true);
      const receiptsJson = JSON.parse(readFileSync(receiptsFile, 'utf8')) as Array<{ id: string }>;
      assert.equal(receiptsJson.length, 2);

      // Stage 3: Draft batch with inv1, then mark inv1 as red_flushed -> reimburse & new batch MUST be hard-blocked!
      const draftBatch = createExpenseBatchDraft(book, { title: '待阻断费用包', documentIds: [inv1.documentId] });
      recordManualOfficialVerificationHuman(book, { documentId: inv1.documentId, state: 'red_flushed', note: '已红冲' }, confirm);

      assert.throws(
        () => reimburseExpenseBatchHuman(book, { batchId: draftBatch.batchId, period: '2026-Q1', entryDate: '2026-02-15' }, confirm),
        /已红冲/,
      );
      assert.throws(
        () =>
          reimburseAndPostExpenseBatchHuman(
            book,
            { batchId: draftBatch.batchId, period: '2026-Q1', entryDate: '2026-02-15' },
            confirm,
          ),
        /已红冲/,
      );

      // Mark inv2 cancelled -> cannot be selected into new expense batch OR generic journal draft!
      recordManualOfficialVerificationHuman(book, { documentId: inv2.documentId, state: 'cancelled' }, confirm);
      assert.throws(
        () => createExpenseBatchDraft(book, { title: '误报作废票', documentIds: [inv2.documentId] }),
        /已作废/,
      );
      assert.throws(
        () =>
          createDraftEntry(book, {
            period: '2026-Q1',
            entryDate: '2026-02-18',
            description: '通用草稿引用作废票',
            sourceType: 'manual_test',
            sourceId: 'cancelled_ref',
            sourceEvent: 'evt_1',
            documentId: inv2.documentId,
            lines: [
              { accountCode: '6602', amountCents: 51500n },
              { accountCode: '1002', amountCents: -51500n },
            ],
          }),
        /已作废/,
      );

      // Stage 4: Archive now flags verification_failed!
      const arcFailed = generateMonthlyArchive(book, '2026-02', { createdBy: 'owner' });
      assert.equal(arcFailed.report.authenticity.ok, false);
      assert.equal(arcFailed.report.authenticity.verificationLevel, 'verification_failed');
      assert.equal(arcFailed.report.security.ok, false);
      assert.equal(arcFailed.report.authenticity.failedVerificationInvoices.length, 2);

      // Receipt history keeps full audit trail
      assert.equal(listVerificationReceipts(book, inv1.documentId).length, 2);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps MCP strictly isolated from credentials and verification writes (read-only status only)', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    for (const forbidden of [
      'verifier_set_credentials',
      'verifier_get_credentials',
      'invoice_verify_online',
      'invoice_verify_manual',
      'invoice_set_verified',
    ]) {
      assert.equal(names.includes(forbidden), false);
    }

    const { dir, book } = makeTempBook();
    try {
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const ing = ingestXmlUpload(book, { originalFilename: 'cloud.xml', xmlBuffer: cloudXml, sourceChannel: 'manual_upload' });
      const confirm = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      recordManualOfficialVerificationHuman(book, { documentId: ing.documentId, state: 'valid' }, confirm);

      // AI can read current verification status
      const list = handleMcpToolCall(book, 'expense_list_invoices', {}) as Array<{ id: string; verifyState: string; verifyChannel: string }>;
      const found = list.find((i) => i.id === ing.documentId)!;
      assert.equal(found.verifyState, 'valid');
      assert.equal(found.verifyChannel, 'manual_official');

      // AI cannot pass credential/verification override parameters
      assert.throws(() => handleMcpToolCall(book, 'expense_list_invoices', { secret_key: 'x' }), /forbidden parameter/);
      assert.throws(() => handleMcpToolCall(book, 'expense_list_invoices', { tencentSecretKey: 'x' }), /forbidden parameter/);
      assert.throws(() => handleMcpToolCall(book, 'expense_list_invoices', { aliyunAppCode: 'x' }), /forbidden parameter/);
      assert.throws(() => handleMcpToolCall(book, 'expense_list_invoices', { verify_state: 'valid' }), /forbidden parameter/);
      assert.throws(() => handleMcpToolCall(book, 'expense_create_batch_draft', { title: 't', document_ids: [ing.documentId], verification_status: 'verified_external' }), /forbidden parameter/);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('UI server verifier endpoints enforce CSRF, mask keys, reject custom URLs, and persist manual verification', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-verify-ui-'));
    const srv = await startUiServer({ dataDir: dir, port: 0, openBrowser: false });
    try {
      const req = (pathStr: string, method: string, headers: Record<string, string>, body?: string) =>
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
      const authHeaders = {
        Host: `127.0.0.1:${srv.port}`,
        Origin: `http://127.0.0.1:${srv.port}`,
        'X-OPC-CSRF': srv.csrfToken,
        'Content-Type': 'application/json',
      };

      // Default is disabled (zero outbound)
      const def = JSON.parse((await req('/api/verifier/settings', 'GET', { Host: `127.0.0.1:${srv.port}` })).body);
      assert.equal(def.mode, 'disabled');
      assert.equal(def.configured, false);

      // Missing CSRF blocked
      const noCsrf = await req('/api/human/verifier/settings', 'POST', { Host: `127.0.0.1:${srv.port}` }, JSON.stringify({ mode: 'disabled' }));
      assert.equal(noCsrf.status, 403);

      // Served HTML regression check: template-literal must NOT eat \d into /^d{20}$/, and Aliyun parked!
      const htmlRes = await req('/', 'GET', { Host: `127.0.0.1:${srv.port}` });
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.body.includes('/^[0-9]{20}$/'), true);
      assert.equal(htmlRes.body.includes('/^d{20}$/'), false);
      assert.equal(htmlRes.body.includes('aliyun_market'), false);

      // Custom URL & parked Aliyun mode blocked
      const badUrl = await req('/api/human/verifier/settings', 'POST', authHeaders, JSON.stringify({ mode: 'tencent_cloud', customUrl: 'http://127.0.0.1' }));
      assert.equal(badUrl.status, 400);
      const parkedAli = await req('/api/human/verifier/settings', 'POST', authHeaders, JSON.stringify({ mode: 'aliyun_market' }));
      assert.equal(parkedAli.status, 400);

      // Save Tencent masked echo
      const savedRes = await req(
        '/api/human/verifier/settings',
        'POST',
        authHeaders,
        JSON.stringify({ mode: 'tencent_cloud', tencentSecretId: 'AKIDDEMO998877665544', tencentSecretKey: 'KEYDEMO112233445566' }),
      );
      assert.equal(savedRes.status, 200);
      assert.equal(savedRes.body.includes('AKIDDEMO998877665544'), false);
      assert.equal(savedRes.body.includes('KEYDEMO112233445566'), false);
      assert.match(savedRes.body, /AKID\*\*\*\*5544/);

      // Reset switches mode back to disabled while preserving saved credentials
      const resetRes = await req('/api/human/verifier/reset', 'POST', authHeaders, '{}');
      assert.equal(resetRes.status, 200);
      const resetJson = JSON.parse(resetRes.body);
      assert.equal(resetJson.mode, 'disabled');
      assert.equal(resetJson.hasTencentSecretId, true);

      // Clear deletes credentials completely
      const clearRes = await req('/api/human/verifier/clear', 'POST', authHeaders, '{}');
      assert.equal(clearRes.status, 200);
      assert.equal(JSON.parse(clearRes.body).hasTencentSecretId, false);

      // Upload XML and verify manually via API
      const cloudXml = readFileSync(path.join(FIXTURES_DIR, 'synthetic-einvoice-expense-cloud.xml'));
      const up = await req('/api/invoices/upload-xml', 'POST', authHeaders, JSON.stringify({ filename: 'cloud.xml', xmlBase64: cloudXml.toString('base64') }));
      const docId = JSON.parse(up.body).documentId as string;

      const mv = await req(
        `/api/human/invoices/${encodeURIComponent(docId)}/verify-manual`,
        'POST',
        authHeaders,
        JSON.stringify({ state: 'valid', note: '税局官网核对一致' }),
      );
      assert.equal(mv.status, 200);
      assert.equal(JSON.parse(mv.body).receipt.state, 'valid');

      // Online verify when disabled returns clear error (no silent fake verify!)
      const disOnline = await req(`/api/human/invoices/${encodeURIComponent(docId)}/verify-online`, 'POST', authHeaders, '{}');
      assert.equal(disOnline.status, 400);
      assert.match(disOnline.body, /离线默认/);

      // Bootstrap archive list must sanitize host paths (no drive letters like C:\ or E:\)
      const genArc = await req('/api/human/archives/generate', 'POST', authHeaders, JSON.stringify({ archiveMonth: '2026-02', actorId: 'local_owner' }));
      assert.equal(genArc.status, 200);
      const bootJson = JSON.parse((await req('/api/bootstrap', 'GET', { Host: `127.0.0.1:${srv.port}` })).body);
      assert.equal(bootJson.archives.length, 1);
      assert.equal(/^[A-Za-z]:[\\/]/.test(bootJson.archives[0].bundleDir), false);
      assert.match(bootJson.archives[0].relativeDir, /^archives\/2026-02_/);

      // Ensure getMaskedVerifierSettings agrees
      assert.equal(getMaskedVerifierSettings(dir).mode, 'disabled');
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
