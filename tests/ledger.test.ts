import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBook, RetryableLockError } from '../src/db.js';
import {
  allocateSettlementHuman,
  closePeriodHuman,
  createContract,
  createDraftEntry,
  createMilestone,
  createParty,
  ensureAccountingPeriod,
  getAccountBalances,
  getFourNumbersSummary,
  getJournalEntryDetail,
  HumanApprovalRequiredError,
  IdempotencyConflictError,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  markMilestoneFulfilled,
  postDraftEntryHuman,
  reversePostedEntryHuman,
  seedDefaultAccounts,
  updateDraftDescription,
  voidDraftEntryHuman,
} from '../src/ledger.js';
import { ingestEInvoiceByImportId, registerControlledImport } from '../src/einvoice-xml.js';
import { parseYuanToCents } from '../src/money.js';

function withTempBook(fn: (ctx: { dir: string; book: ReturnType<typeof openBook> }) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-ledger-test-'));
  const book = openBook(dir);
  try {
    seedDefaultAccounts(book);
    ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
    ensureAccountingPeriod(book, '2026-Q2', '2026-04-01', '2026-06-30');
    fn({ dir, book });
  } finally {
    book.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Ledger core, four-number separation, immutability, concurrency, and reversal', () => {
  it('SEPARATE general taxpayer 6% teaching example: 106,000 -> 100,000 + 6,000, collect 40,000 -> 66,000, invoice import does not double-book revenue', () => {
    withTempBook(({ book }) => {
      const partyId = createParty(book, { kind: 'customer', name: '教学客户（合成）', taxpayerType: 'general' });
      const ctrId = createContract(book, {
        partyId,
        title: '一般纳税人 6% 教学反例合同',
        contractAmountCents: parseYuanToCents('106000.00'),
      });
      const msId = createMilestone(book, {
        contractId: ctrId,
        seqNo: 1,
        title: '验收完成',
        amountCents: parseYuanToCents('106000.00'),
        recognitionRule: '履约与纳税义务同时发生',
        evidenceRequired: '验收单',
      });
      markMilestoneFulfilled(book, {
        milestoneId: msId,
        fulfilledAt: '2026-02-10',
        taxObligationDate: '2026-02-10',
        evidenceRef: 'TEACH-01',
      });

      const arDraft = createDraftEntry(book, {
        period: '2026-Q1',
        entryDate: '2026-02-10',
        description: '确认含税 ¥106,000 应收/收入/销项税',
        sourceType: 'milestone',
        sourceId: msId,
        sourceEvent: 'revenue_recognized',
        partyId,
        contractId: ctrId,
        milestoneId: msId,
        lines: [
          { accountCode: '1122', amountCents: parseYuanToCents('106000.00') },
          { accountCode: '6001', amountCents: parseYuanToCents('-100000.00') },
          { accountCode: '2221.01', amountCents: parseYuanToCents('-6000.00') },
        ],
      });

      const receiptDraft = createDraftEntry(book, {
        period: '2026-Q1',
        entryDate: '2026-02-20',
        description: '收到 ¥40,000 部分回款（不重复确收）',
        sourceType: 'bank_receipt',
        sourceId: 'rc_teach_1',
        sourceEvent: 'cash_collected',
        partyId,
        contractId: ctrId,
        lines: [
          { accountCode: '1002', amountCents: parseYuanToCents('40000.00') },
          { accountCode: '1122', amountCents: parseYuanToCents('-40000.00') },
        ],
      });

      const human = issueHumanConfirmation({
        actorId: 'tester',
        authContext: 'human_test_harness',
        expectedDraftVersion: 1n,
      });
      postDraftEntryHuman(book, arDraft.entryId, human);
      postDraftEntryHuman(book, receiptDraft.entryId, human);

      allocateSettlementHuman(
        book,
        {
          direction: 'ar_receipt',
          partyId,
          itemLineId: arDraft.lineIds[0]!,
          cashLineId: receiptDraft.lineIds[1]!,
          allocatedCents: parseYuanToCents('40000.00'),
          allocatedDate: '2026-02-20',
        },
        human,
      );

      // Import the 6% XML invoice — must NOT double-book revenue!
      const fixturePath = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'synthetic-einvoice-general-6pct.xml');
      const imp = registerControlledImport(book, { sourceKind: 'einvoice_xml', localFilePath: fixturePath });
      const ing = ingestEInvoiceByImportId(book, { importId: imp.importId, contractId: ctrId, milestoneId: msId });
      assert.equal(ing.status, 'ingested');
      assert.equal(ing.verificationStatus, 'unverified');

      const summary = getFourNumbersSummary(book, { contractId: ctrId });
      assert.equal(summary.contractAmountYuan, '106000.00');
      assert.equal(summary.revenueExTaxYuan, '100000.00'); // NOT 200,000!
      assert.equal(summary.outputTaxYuan, '6000.00');
      assert.equal(summary.invoicedTotalYuan, '106000.00');
      assert.equal(summary.collectedCashYuan, '40000.00');
      assert.equal(summary.outstandingReceivableYuan, '66000.00');
      assert.equal(summary.unallocatedReceiptYuan, '0.00');
    });
  });

  it('supports one receipt allocated across multiple items & blocks over-allocation on both ends', () => {
    withTempBook(({ book }) => {
      const partyId = createParty(book, { kind: 'customer', name: '多笔核销客户' });
      const human = issueHumanConfirmation({ actorId: 'tester', authContext: 'human_test_harness', expectedDraftVersion: 1n });

      const ar1 = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-10', description: 'AR1',
        sourceType: 'm', sourceId: '1', sourceEvent: 'rec', partyId,
        lines: [{ accountCode: '1122', amountCents: 30000n }, { accountCode: '6001', amountCents: -30000n }],
      });
      const ar2 = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-12', description: 'AR2',
        sourceType: 'm', sourceId: '2', sourceEvent: 'rec', partyId,
        lines: [{ accountCode: '1122', amountCents: 20000n }, { accountCode: '6001', amountCents: -20000n }],
      });
      const cash = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-15', description: 'Cash 600 (overpay 100)',
        sourceType: 'b', sourceId: '1', sourceEvent: 'pay', partyId,
        lines: [{ accountCode: '1002', amountCents: 60000n }, { accountCode: '1122', amountCents: -60000n }],
      });
      postDraftEntryHuman(book, ar1.entryId, human);
      postDraftEntryHuman(book, ar2.entryId, human);
      postDraftEntryHuman(book, cash.entryId, human);

      allocateSettlementHuman(book, {
        direction: 'ar_receipt', partyId, itemLineId: ar1.lineIds[0]!, cashLineId: cash.lineIds[1]!,
        allocatedCents: 30000n, allocatedDate: '2026-01-15',
      }, human);

      // Over-allocate AR1 blocked
      assert.throws(() => {
        allocateSettlementHuman(book, {
          direction: 'ar_receipt', partyId, itemLineId: ar1.lineIds[0]!, cashLineId: cash.lineIds[1]!,
          allocatedCents: 1n, allocatedDate: '2026-01-15',
        }, human);
      }, /over-allocation/);

      allocateSettlementHuman(book, {
        direction: 'ar_receipt', partyId, itemLineId: ar2.lineIds[0]!, cashLineId: cash.lineIds[1]!,
        allocatedCents: 20000n, allocatedDate: '2026-01-15',
      }, human);

      const sum = getFourNumbersSummary(book);
      assert.equal(sum.outstandingReceivableYuan, '0.00');
      assert.equal(sum.unallocatedReceiptYuan, '100.00'); // Prepayment / excess kept unallocated!
    });
  });

  it('enforces idempotency replay vs same-key different-content conflict', () => {
    withTempBook(({ book }) => {
      const partyId = createParty(book, { kind: 'customer', name: '幂等测试' });
      const first = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-05', description: 'Same',
        sourceType: 'ms', sourceId: 's1', sourceEvent: 'rec', partyId,
        lines: [{ accountCode: '1122', amountCents: 10000n }, { accountCode: '6001', amountCents: -10000n }],
      });
      const replay = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-05', description: 'Same',
        sourceType: 'ms', sourceId: 's1', sourceEvent: 'rec', partyId,
        lines: [{ accountCode: '1122', amountCents: 10000n }, { accountCode: '6001', amountCents: -10000n }],
      });
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.entryId, first.entryId);

      assert.throws(() => {
        createDraftEntry(book, {
          period: '2026-Q1', entryDate: '2026-01-05', description: 'Tampered',
          sourceType: 'ms', sourceId: 's1', sourceEvent: 'rec', partyId,
          lines: [{ accountCode: '1122', amountCents: 99999n }, { accountCode: '6001', amountCents: -99999n }],
        });
      }, IdempotencyConflictError);
    });
  });

  it('blocks direct SQL posted insert, mutating posted entries/lines, non-leaf accounts, account meaning rewrite, and fake confirmed_by', () => {
    withTempBook(({ book }) => {
      // 1. Direct insert as posted blocked by trigger
      assert.throws(() => {
        book.db.prepare(
          `INSERT INTO journal_entries (
             id, book_id, period, entry_date, description, status, draft_version, content_hash,
             source_type, source_id, source_event, currency, created_at
           ) VALUES ('bad_1', ?, '2026-Q1', '2026-01-01', 'hack', 'posted', 1, 'h', 't', '1', 'e', 'CNY', 'now')`,
        ).run(book.bookId);
      }, /direct insert of posted/);

      // 2. Non-leaf account (2221) blocked by trigger
      assert.throws(() => {
        createDraftEntry(book, {
          period: '2026-Q1', entryDate: '2026-01-05', description: 'non-leaf',
          sourceType: 't', sourceId: 'nl', sourceEvent: 'e',
          lines: [{ accountCode: '1122', amountCents: 100n }, { accountCode: '2221', amountCents: -100n }],
        });
      }, /non-leaf account/);

      // 3. Untrusted fake confirmed_by token rejected
      const draft = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-05', description: 'valid',
        sourceType: 't', sourceId: 'v1', sourceEvent: 'e',
        lines: [{ accountCode: '1122', amountCents: 10000n }, { accountCode: '6001', amountCents: -10000n }],
      });
      assert.throws(() => {
        postDraftEntryHuman(book, draft.entryId, { actorId: 'mcp_hacker', expectedDraftVersion: 1n } as never);
      }, HumanApprovalRequiredError);

      // 4. Draft version mismatch rejected after edit
      const nextVer = updateDraftDescription(book, draft.entryId, 'edited description');
      assert.equal(nextVer, 2n);
      const stale = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      assert.throws(() => postDraftEntryHuman(book, draft.entryId, stale), /draft version mismatch/);

      // Post with fresh version 2n
      const fresh = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 2n });
      postDraftEntryHuman(book, draft.entryId, fresh);

      // 5. Immutable posted entry & lines
      assert.throws(() => {
        book.db.prepare(`UPDATE journal_entries SET description = 'tamper' WHERE id = ?`).run(draft.entryId);
      }, /immutable/);
      assert.throws(() => {
        book.db.prepare(`DELETE FROM journal_entries WHERE id = ?`).run(draft.entryId);
      }, /cannot delete posted/);
      assert.throws(() => {
        book.db.prepare(`UPDATE journal_lines SET amount_cents = 1 WHERE entry_id = ?`).run(draft.entryId);
      }, /cannot modify/);

      // 6. Account meaning locked once used in posted entry
      assert.throws(() => {
        book.db.prepare(`UPDATE accounts SET type = 'expense' WHERE code = '6001'`).run();
      }, /cannot change accounting meaning/);

      // 7. Reversal: cannot close with pending draft; after posting, close Q1; reverse in Q2 leaves Q1 balances unchanged!
      const partyId = createParty(book, { kind: 'customer', name: '冲正客户' });
      const d2 = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-10', description: '待冲正应收',
        sourceType: 't', sourceId: 'r1', sourceEvent: 'e', partyId,
        lines: [{ accountCode: '1122', amountCents: 50000n }, { accountCode: '6001', amountCents: -50000n }],
      });
      assert.throws(() => closePeriodHuman(book, '2026-Q1', fresh), /draft entries remain/);

      const cash = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-01-12', description: '回款',
        sourceType: 't', sourceId: 'r2', sourceEvent: 'e', partyId,
        lines: [{ accountCode: '1002', amountCents: 20000n }, { accountCode: '1122', amountCents: -20000n }],
      });
      const v1 = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      postDraftEntryHuman(book, d2.entryId, v1);
      postDraftEntryHuman(book, cash.entryId, v1);
      allocateSettlementHuman(book, {
        direction: 'ar_receipt', partyId, itemLineId: d2.lineIds[0]!, cashLineId: cash.lineIds[1]!,
        allocatedCents: 20000n, allocatedDate: '2026-01-12',
      }, v1);

      closePeriodHuman(book, '2026-Q1', v1);
      // Reopen closed period blocked
      assert.throws(() => {
        book.db.prepare(`UPDATE accounting_periods SET closed = 0 WHERE period = '2026-Q1'`).run();
      }, /cannot be reopened/);

      const q1BalBefore = getAccountBalances(book, { asOfPeriod: '2026-Q1' });

      // Reverse d2 in open period 2026-Q2
      const rev = reversePostedEntryHuman(book, {
        originalEntryId: d2.entryId,
        reversalPeriod: '2026-Q2',
        reversalDate: '2026-04-02',
        reason: '测试全额会计冲正',
      }, v1);
      assert.equal(rev.isTaxRedInvoice, false);
      assert.equal(rev.reversedAllocationIds.length, 1);

      // Duplicate reversal blocked
      assert.throws(() => {
        reversePostedEntryHuman(book, {
          originalEntryId: d2.entryId,
          reversalPeriod: '2026-Q2',
          reversalDate: '2026-04-03',
          reason: '重复冲正',
        }, v1);
      }, /already been reversed/);

      // Historical Q1 balances are 100% unchanged!
      const q1BalAfter = getAccountBalances(book, { asOfPeriod: '2026-Q1' });
      assert.deepEqual(q1BalAfter, q1BalBefore);
    });
  });

  it('dual-connection write contention returns RetryableLockError on short busy timeout', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-lock-test-'));
    const conn1 = openBook(dir, { busyTimeoutMs: 50 });
    const conn2 = openBook(dir, { busyTimeoutMs: 50 });
    try {
      seedDefaultAccounts(conn1);
      ensureAccountingPeriod(conn1, '2026-Q1', '2026-01-01', '2026-03-31');
      const d = createDraftEntry(conn1, {
        period: '2026-Q1', entryDate: '2026-01-10', description: 'concurrent test',
        sourceType: 'c', sourceId: '1', sourceEvent: 'e',
        lines: [{ accountCode: '1122', amountCents: 1000n }, { accountCode: '6001', amountCents: -1000n }],
      });
      const human = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });

      // Hold IMMEDIATE lock on conn1 while conn2 attempts to post/close
      conn1.db.exec('BEGIN IMMEDIATE');
      assert.throws(() => postDraftEntryHuman(conn2, d.entryId, human), RetryableLockError);
      assert.throws(() => closePeriodHuman(conn2, '2026-Q1', human), RetryableLockError);
      conn1.db.exec('ROLLBACK');

      // Once lock released, conn2 succeeds cleanly
      const posted = postDraftEntryHuman(conn2, d.entryId, human);
      assert.equal(posted.status, 'posted');
    } finally {
      conn1.close();
      conn2.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ledgerCoverageCheck reports signed unfulfilled milestones as informational hint only, NOT missing entry', () => {
    withTempBook(({ book }) => {
      const partyId = createParty(book, { kind: 'customer', name: '覆盖检查客户' });
      const ctrId = createContract(book, {
        partyId, title: '未履约合同', contractAmountCents: 5000000n, status: 'signed',
      });
      createMilestone(book, {
        contractId: ctrId, seqNo: 1, title: '尚未履约阶段', amountCents: 5000000n,
        recognitionRule: '验收后确收', evidenceRequired: '验收单',
      });

      const cov = ledgerCoverageCheck(book);
      assert.equal(cov.missingEntries.length, 0);
      assert.equal(cov.informationalHints.length, 1);
      assert.equal(cov.informationalHints[0]!.kind, 'signed_unfulfilled_milestone');
    });
  });

  it('voidDraftEntryHuman unblocks close-period, frees squatted source triple, preserves audit log, and exposes full draft lines', () => {
    withTempBook(({ book }) => {
      const partyId = createParty(book, { kind: 'customer', name: '作废草稿测试' });
      const badDraft = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-02-01', description: 'AI 错误草稿',
        sourceType: 'ms', sourceId: 'ms_squat', sourceEvent: 'rec', partyId,
        lines: [
          { accountCode: '1122', amountCents: 99999n, memo: '错误金额' },
          { accountCode: '6001', amountCents: -99999n, memo: '错误收入' },
        ],
        actorKind: 'mcp_tool', actorId: 'mcp_stdio',
      });

      // Human can inspect full draft accounts & exact yuan amounts via both detail & check
      const detail = getJournalEntryDetail(book, badDraft.entryId);
      assert.equal(detail.lines.length, 2);
      assert.equal(detail.lines[0]!.accountCode, '1122');
      assert.equal(detail.lines[0]!.direction, '借');
      assert.equal(detail.lines[0]!.amountYuan, '999.99');

      const cov = ledgerCoverageCheck(book);
      assert.equal(cov.draftEntriesPendingApproval.length, 1);
      assert.equal(cov.draftEntriesPendingApproval[0]!.sourceTriple, 'ms|ms_squat|rec');
      assert.equal(cov.draftEntriesPendingApproval[0]!.lines.length, 2);
      assert.equal(cov.draftEntriesPendingApproval[0]!.lines[0]!.amountYuan, '999.99');

      // Cannot close period while draft exists
      const v1 = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 1n });
      assert.throws(() => closePeriodHuman(book, '2026-Q1', v1), /draft entries remain/);

      // Version mismatch on void rejected
      const wrongVer = issueHumanConfirmation({ actorId: 'owner', authContext: 'human_test_harness', expectedDraftVersion: 99n });
      assert.throws(() => voidDraftEntryHuman(book, { entryId: badDraft.entryId, reason: 'bad version' }, wrongVer), /draft version mismatch/);

      // Void with exact version succeeds and frees source triple
      const voided = voidDraftEntryHuman(book, { entryId: badDraft.entryId, reason: 'AI 金额错误，作废重开' }, v1);
      assert.equal(voided.voided, true);
      assert.equal(voided.releasedSourceTriple, 'ms|ms_squat|rec');

      // Audit log recorded permanent void record
      const audit = book.db.prepare(`SELECT event_type, actor_id FROM audit_log WHERE event_type = 'journal_draft_voided'`).get() as { event_type: string; actor_id: string } | undefined;
      assert.equal(audit?.event_type, 'journal_draft_voided');
      assert.equal(audit?.actor_id, 'owner');

      // Human can now reuse the source triple cleanly and post & close period
      const realDraft = createDraftEntry(book, {
        period: '2026-Q1', entryDate: '2026-02-01', description: '人工正确凭证',
        sourceType: 'ms', sourceId: 'ms_squat', sourceEvent: 'rec', partyId,
        lines: [{ accountCode: '1122', amountCents: 10000n }, { accountCode: '6001', amountCents: -10000n }],
      });
      postDraftEntryHuman(book, realDraft.entryId, v1);

      // Cannot void a posted entry
      assert.throws(() => voidDraftEntryHuman(book, { entryId: realDraft.entryId, reason: 'try void posted' }, v1), /cannot void/);

      // Closing period now succeeds!
      closePeriodHuman(book, '2026-Q1', v1);
    });
  });
});
