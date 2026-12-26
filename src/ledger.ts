import { createHash, randomUUID } from 'node:crypto';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import { assertAmountInBounds, formatCentsToYuan } from './money.js';

export class IdempotencyConflictError extends Error {
  readonly code = 'IDEMPOTENCY_CONFLICT';
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export class HumanApprovalRequiredError extends Error {
  readonly code = 'HUMAN_APPROVAL_REQUIRED';
  constructor(message: string) {
    super(message);
    this.name = 'HumanApprovalRequiredError';
  }
}

/**
 * Trusted human confirmation brand symbol.
 * MCP / model tool code MUST NOT hold or expose a way to construct this token.
 */
const HUMAN_CONFIRMATION_BRAND: unique symbol = Symbol('HumanConfirmationToken');

export interface HumanConfirmationToken {
  readonly [HUMAN_CONFIRMATION_BRAND]: true;
  readonly actorId: string;
  readonly authContext:
    | 'local_cli_tty'
    | 'local_cli_explicit_confirm'
    | 'local_web_human_confirm'
    | 'human_test_harness';
  readonly expectedDraftVersion: bigint;
  readonly confirmedAt: string;
}

/**
 * Constructs a HumanConfirmationToken ONLY for independent human entry points
 * (local CLI confirmation flow, local authenticated web UI, or isolated tests). Never export through MCP.
 */
export function issueHumanConfirmation(params: {
  actorId: string;
  authContext:
    | 'local_cli_tty'
    | 'local_cli_explicit_confirm'
    | 'local_web_human_confirm'
    | 'human_test_harness';
  expectedDraftVersion: bigint;
}): HumanConfirmationToken {
  const actorId = params.actorId.trim();
  if (!actorId) {
    throw new HumanApprovalRequiredError('human actorId must be non-empty');
  }
  if (typeof params.expectedDraftVersion !== 'bigint' || params.expectedDraftVersion < 1n) {
    throw new HumanApprovalRequiredError('expectedDraftVersion must be a positive bigint');
  }
  return Object.freeze({
    [HUMAN_CONFIRMATION_BRAND]: true as const,
    actorId,
    authContext: params.authContext,
    expectedDraftVersion: params.expectedDraftVersion,
    confirmedAt: new Date().toISOString(),
  });
}

export function assertHumanConfirmation(token: unknown): asserts token is HumanConfirmationToken {
  if (
    typeof token !== 'object' ||
    token === null ||
    !(HUMAN_CONFIRMATION_BRAND in token) ||
    (token as HumanConfirmationToken)[HUMAN_CONFIRMATION_BRAND] !== true
  ) {
    throw new HumanApprovalRequiredError(
      'posting/closing/reversing requires an independent HumanConfirmationToken (MCP/model confirmed_by parameters are never trusted)',
    );
  }
}

/**
 * Simplified China 《小企业会计准则》 chart of accounts for OPC MVP.
 */
export const DEFAULT_ACCOUNTS: ReadonlyArray<{
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  normal_balance: 'debit' | 'credit';
  parent_code: string | null;
  is_leaf: 0 | 1;
  ar_ap_kind: 'ar' | 'ap' | 'cash' | 'tax' | 'revenue' | 'expense' | 'none';
}> = [
  { code: '1002', name: '银行存款', type: 'asset', normal_balance: 'debit', parent_code: null, is_leaf: 1, ar_ap_kind: 'cash' },
  { code: '1122', name: '应收账款', type: 'asset', normal_balance: 'debit', parent_code: null, is_leaf: 1, ar_ap_kind: 'ar' },
  { code: '2202', name: '应付账款', type: 'liability', normal_balance: 'credit', parent_code: null, is_leaf: 1, ar_ap_kind: 'ap' },
  { code: '2221', name: '应交税费', type: 'liability', normal_balance: 'credit', parent_code: null, is_leaf: 0, ar_ap_kind: 'none' },
  { code: '2221.01', name: '应交增值税-销项税额/小规模应交', type: 'liability', normal_balance: 'credit', parent_code: '2221', is_leaf: 1, ar_ap_kind: 'tax' },
  { code: '2221.02', name: '应交增值税-进项税额', type: 'liability', normal_balance: 'debit', parent_code: '2221', is_leaf: 1, ar_ap_kind: 'tax' },
  { code: '3001', name: '实收资本', type: 'equity', normal_balance: 'credit', parent_code: null, is_leaf: 1, ar_ap_kind: 'none' },
  { code: '6001', name: '主营业务收入', type: 'revenue', normal_balance: 'credit', parent_code: null, is_leaf: 1, ar_ap_kind: 'revenue' },
  { code: '6602', name: '管理费用', type: 'expense', normal_balance: 'debit', parent_code: null, is_leaf: 1, ar_ap_kind: 'expense' },
];

export function seedDefaultAccounts(handle: BookHandle): void {
  withWriteTransaction(handle.db, () => {
    const stmt = handle.db.prepare(`
      INSERT OR IGNORE INTO accounts (code, name, type, normal_balance, parent_code, is_leaf, ar_ap_kind)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const a of DEFAULT_ACCOUNTS) {
      stmt.run(a.code, a.name, a.type, a.normal_balance, a.parent_code, a.is_leaf, a.ar_ap_kind);
    }
  });
}

export function ensureAccountingPeriod(
  handle: BookHandle,
  period: string,
  startDate: string,
  endDate: string,
): void {
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT OR IGNORE INTO accounting_periods (period, start_date, end_date, closed) VALUES (?, ?, ?, 0)`,
      )
      .run(period, startDate, endDate);
  });
}

/**
 * Ensures the quarterly accounting period (`YYYY-Qn`) covering `isoDate` exists.
 * Prevents fresh-book first-run foreign-key failures on today's date.
 */
export function ensureQuarterPeriodForDate(
  handle: BookHandle,
  isoDate: string,
): { period: string; startDate: string; endDate: string } {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(isoDate);
  const now = new Date();
  const year = m ? Number(m[1]) : now.getFullYear();
  const month = m ? Number(m[2]) : now.getMonth() + 1;
  const q = Math.floor((month - 1) / 3) + 1;
  const startMonth = (q - 1) * 3 + 1;
  const endMonth = startMonth + 2;
  const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  const period = `${year}-Q${q}`;
  const startDate = `${year}-${String(startMonth).padStart(2, '0')}-01`;
  const endDate = `${year}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  ensureAccountingPeriod(handle, period, startDate, endDate);
  return { period, startDate, endDate };
}

export function upsertCompanyProfile(
  handle: BookHandle,
  profile: {
    legalName: string;
    taxId?: string;
    taxpayerType: 'small_scale' | 'general';
    filingCycle: 'monthly' | 'quarterly';
    currency?: string;
    region?: string;
  },
): void {
  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO company_profile (book_id, legal_name, tax_id, taxpayer_type, filing_cycle, currency, region, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET
           legal_name = excluded.legal_name,
           tax_id = excluded.tax_id,
           taxpayer_type = excluded.taxpayer_type,
           filing_cycle = excluded.filing_cycle,
           currency = excluded.currency,
           region = excluded.region`,
      )
      .run(
        handle.bookId,
        profile.legalName,
        profile.taxId ?? null,
        profile.taxpayerType,
        profile.filingCycle,
        profile.currency ?? 'CNY',
        profile.region ?? null,
        now,
      );
  });
}

export function createParty(
  handle: BookHandle,
  params: {
    id?: string;
    kind: 'customer' | 'vendor' | 'both';
    name: string;
    taxId?: string;
    taxpayerType?: 'small_scale' | 'general' | 'unknown';
  },
): string {
  const id = params.id ?? `pty_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO parties (id, book_id, kind, name, tax_id, taxpayer_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, handle.bookId, params.kind, params.name, params.taxId ?? null, params.taxpayerType ?? 'unknown', now);
  });
  return id;
}

export function createContract(
  handle: BookHandle,
  params: {
    id?: string;
    partyId: string;
    title: string;
    contractAmountCents: bigint;
    currency?: string;
    status?: 'draft' | 'signed' | 'delivering' | 'completed' | 'terminated';
    backgroundIpDeclared?: boolean;
    contractSha256?: string;
    rawTextRelPath?: string;
  },
): string {
  assertAmountInBounds(params.contractAmountCents, 'contractAmountCents');
  const id = params.id ?? `ctr_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO contracts (
           id, book_id, party_id, title, contract_amount_cents, currency, status,
           background_ip_declared, contract_sha256, raw_text_rel_path, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        handle.bookId,
        params.partyId,
        params.title,
        params.contractAmountCents,
        params.currency ?? 'CNY',
        params.status ?? 'signed',
        params.backgroundIpDeclared ? 1 : 0,
        params.contractSha256 ?? null,
        params.rawTextRelPath ?? null,
        now,
      );
  });
  return id;
}

export function createMilestone(
  handle: BookHandle,
  params: {
    id?: string;
    contractId: string;
    seqNo: number;
    title: string;
    amountCents: bigint;
    currency?: string;
    recognitionRule: string;
    evidenceRequired: string;
  },
): string {
  assertAmountInBounds(params.amountCents, 'milestoneAmountCents');
  if (params.amountCents <= 0n) {
    throw new Error('milestone amountCents must be positive');
  }
  const id = params.id ?? `ms_${randomUUID().slice(0, 12)}`;
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO contract_milestones (
           id, book_id, contract_id, seq_no, title, amount_cents, currency,
           recognition_rule, evidence_required, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(
        id,
        handle.bookId,
        params.contractId,
        params.seqNo,
        params.title,
        params.amountCents,
        params.currency ?? 'CNY',
        params.recognitionRule,
        params.evidenceRequired,
      );
  });
  return id;
}

export function markMilestoneFulfilled(
  handle: BookHandle,
  params: {
    milestoneId: string;
    fulfilledAt: string;
    taxObligationDate: string;
    evidenceRef: string;
  },
): void {
  withWriteTransaction(handle.db, () => {
    const res = handle.db
      .prepare(
        `UPDATE contract_milestones
         SET status = 'fulfilled', fulfilled_at = ?, tax_obligation_date = ?, evidence_ref = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(params.fulfilledAt, params.taxObligationDate, params.evidenceRef, params.milestoneId);
    if (res.changes === 0) {
      throw new Error(`milestone ${params.milestoneId} not found or not in pending status`);
    }
    writeAuditLog(handle, {
      eventType: 'milestone_fulfilled',
      actorKind: 'human',
      actorId: 'local_operator',
      targetType: 'contract_milestone',
      targetId: params.milestoneId,
      detail: { fulfilledAt: params.fulfilledAt, taxObligationDate: params.taxObligationDate },
    });
  });
}

export interface DraftLineInput {
  accountCode: string;
  partyId?: string | null;
  amountCents: bigint; // positive = debit (借), negative = credit (贷)
  memo?: string;
}

export interface CreateDraftInput {
  period: string;
  entryDate: string;
  description: string;
  sourceType: string;
  sourceId: string;
  sourceEvent: string;
  partyId?: string | null;
  contractId?: string | null;
  milestoneId?: string | null;
  documentId?: string | null;
  currency?: string;
  reversalOfEntryId?: string | null;
  reversalReason?: string | null;
  lines: DraftLineInput[];
  actorKind?: 'human' | 'system' | 'mcp_tool';
  actorId?: string;
}

export interface DraftResult {
  entryId: string;
  status: 'draft' | 'posted';
  draftVersion: bigint;
  lineIds: string[];
  idempotentReplay: boolean;
}

function computeEntryContentHash(input: {
  period: string;
  entryDate: string;
  currency: string;
  partyId: string | null;
  contractId: string | null;
  milestoneId: string | null;
  documentId: string | null;
  reversalOfEntryId: string | null;
  lines: Array<{ accountCode: string; partyId: string | null; amountCents: bigint }>;
}): string {
  const canonical = JSON.stringify({
    period: input.period,
    entryDate: input.entryDate,
    currency: input.currency,
    partyId: input.partyId,
    contractId: input.contractId,
    milestoneId: input.milestoneId,
    documentId: input.documentId,
    reversalOfEntryId: input.reversalOfEntryId,
    lines: input.lines
      .map((l) => ({
        a: l.accountCode,
        p: l.partyId,
        c: l.amountCents.toString(),
      }))
      .sort((x, y) => `${x.a}|${x.p ?? ''}|${x.c}`.localeCompare(`${y.a}|${y.p ?? ''}|${y.c}`)),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Transaction-local core of draft journal entry creation (caller MUST hold `BEGIN IMMEDIATE`).
 * Reused by single-transaction workflows such as 1-click expense reimburse + post.
 */
export function createDraftEntryInTransaction(handle: BookHandle, input: CreateDraftInput): DraftResult {
  if (!input.sourceType.trim() || !input.sourceId.trim() || !input.sourceEvent.trim()) {
    throw new Error('sourceType, sourceId, and sourceEvent must all be non-empty');
  }
  if (input.lines.length < 2) {
    throw new Error('journal entry requires at least 2 lines');
  }

  let sum = 0n;
  for (const l of input.lines) {
    assertAmountInBounds(l.amountCents, 'line.amountCents');
    if (l.amountCents === 0n) {
      throw new Error('journal line amountCents must be non-zero');
    }
    sum += l.amountCents;
  }
  if (sum !== 0n) {
    throw new Error(`journal entry lines do not balance (sum=${formatCentsToYuan(sum)})`);
  }

  const currency = input.currency ?? 'CNY';
  const partyId = input.partyId ?? null;
  const contractId = input.contractId ?? null;
  const milestoneId = input.milestoneId ?? null;
  const documentId = input.documentId ?? null;
  const reversalOfEntryId = input.reversalOfEntryId ?? null;

  // Hard block referencing cancelled/red_flushed invoices on new (non-reversal) journal drafts
  if (documentId && !reversalOfEntryId) {
    const docRow = handle.db
      .prepare(`SELECT invoice_no, COALESCE(verify_state, 'unverified') AS verify_state FROM documents WHERE id = ?`)
      .get(documentId) as { invoice_no: string | null; verify_state: string } | undefined;
    if (docRow && (docRow.verify_state === 'cancelled' || docRow.verify_state === 'red_flushed')) {
      const label = docRow.verify_state === 'cancelled' ? '已作废' : '已红冲';
      throw new Error(
        `作废/红冲硬阻断：发票 ${docRow.invoice_no ?? documentId} 已被标记为「${label}」，禁止新建引用该票据的记账草稿`,
      );
    }
  }

  // Validate accounting period & entryDate match BEFORE inserting draft (clear Chinese error!)
  const periodRow = handle.db
    .prepare(`SELECT period, start_date, end_date, closed FROM accounting_periods WHERE period = ?`)
    .get(input.period) as
    | { period: string; start_date: string; end_date: string; closed: bigint }
    | undefined;
  if (periodRow) {
    if (periodRow.closed === 1n) {
      throw new Error(`会计期「${input.period}」已封存锁定，无法再新建草稿`);
    }
    if (input.entryDate < periodRow.start_date || input.entryDate > periodRow.end_date) {
      throw new Error(
        `日期 ${input.entryDate} 不在会计期「${input.period}」（${periodRow.start_date} 至 ${periodRow.end_date}）内`,
      );
    }
  }

  const contentHash = computeEntryContentHash({
    period: input.period,
    entryDate: input.entryDate,
    currency,
    partyId,
    contractId,
    milestoneId,
    documentId,
    reversalOfEntryId,
    lines: input.lines.map((l) => ({
      accountCode: l.accountCode,
      partyId: l.partyId ?? partyId,
      amountCents: l.amountCents,
    })),
  });

  const existing = handle.db
    .prepare(
      `SELECT id, status, draft_version, content_hash
       FROM journal_entries
       WHERE source_type = ? AND source_id = ? AND source_event = ?`,
    )
    .get(input.sourceType, input.sourceId, input.sourceEvent) as
    | { id: string; status: 'draft' | 'posted'; draft_version: bigint; content_hash: string }
    | undefined;

  if (existing) {
    if (existing.content_hash !== contentHash) {
      throw new IdempotencyConflictError(
        `idempotency conflict for (${input.sourceType}, ${input.sourceId}, ${input.sourceEvent}): same source key with different payload; manual review required`,
      );
    }
    const lines = handle.db
      .prepare(`SELECT id FROM journal_lines WHERE entry_id = ? ORDER BY line_no`)
      .all(existing.id) as Array<{ id: string }>;
    return {
      entryId: existing.id,
      status: existing.status,
      draftVersion: existing.draft_version,
      lineIds: lines.map((r) => r.id),
      idempotentReplay: true,
    };
  }

  const entryId = `je_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  handle.db
    .prepare(
      `INSERT INTO journal_entries (
         id, book_id, period, entry_date, description, status, draft_version, content_hash,
         source_type, source_id, source_event, party_id, contract_id, milestone_id, document_id,
         currency, reversal_of_entry_id, reversal_reason, created_at
       ) VALUES (?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entryId,
      handle.bookId,
      input.period,
      input.entryDate,
      input.description,
      contentHash,
      input.sourceType,
      input.sourceId,
      input.sourceEvent,
      partyId,
      contractId,
      milestoneId,
      documentId,
      currency,
      reversalOfEntryId,
      input.reversalReason ?? null,
      now,
    );

  const insertLine = handle.db.prepare(
    `INSERT INTO journal_lines (id, entry_id, line_no, account_code, party_id, currency, amount_cents, memo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const lineIds: string[] = [];
  input.lines.forEach((l, idx) => {
    const lineId = `jl_${randomUUID().slice(0, 12)}`;
    insertLine.run(
      lineId,
      entryId,
      idx + 1,
      l.accountCode,
      l.partyId ?? partyId,
      currency,
      l.amountCents,
      l.memo ?? null,
    );
    lineIds.push(lineId);
  });

  writeAuditLog(handle, {
    eventType: 'journal_draft_created',
    actorKind: input.actorKind ?? 'system',
    actorId: input.actorId ?? 'system',
    targetType: 'journal_entry',
    targetId: entryId,
    detail: { period: input.period, sourceType: input.sourceType, sourceEvent: input.sourceEvent },
  });

  return {
    entryId,
    status: 'draft',
    draftVersion: 1n,
    lineIds,
    idempotentReplay: false,
  };
}

/**
 * Creates a draft journal entry.
 * Idempotent by (source_type, source_id, source_event):
 *   - same key + same content_hash -> returns existing entry (idempotentReplay = true)
 *   - same key + different content_hash -> throws IdempotencyConflictError
 */
export function createDraftEntry(handle: BookHandle, input: CreateDraftInput): DraftResult {
  return withWriteTransaction(handle.db, () => createDraftEntryInTransaction(handle, input));
}

/**
 * Updates a draft entry description / date and monotonically increments draft_version.
 * Posting with an older expectedDraftVersion will be rejected by DB trigger.
 */
export function updateDraftDescription(
  handle: BookHandle,
  entryId: string,
  newDescription: string,
): bigint {
  return withWriteTransaction(handle.db, () => {
    const row = handle.db
      .prepare(`SELECT status, draft_version FROM journal_entries WHERE id = ?`)
      .get(entryId) as { status: string; draft_version: bigint } | undefined;
    if (!row) throw new Error(`draft entry not found: ${entryId}`);
    if (row.status !== 'draft') throw new Error(`entry ${entryId} is already posted and immutable`);
    const nextVersion = row.draft_version + 1n;
    handle.db
      .prepare(`UPDATE journal_entries SET description = ?, draft_version = ? WHERE id = ?`)
      .run(newDescription, nextVersion, entryId);
    return nextVersion;
  });
}

/**
 * Returns full details of a journal entry (draft or posted), including line accounts,
 * debit/credit directions, exact yuan amounts, and source triple for human review.
 */
export interface JournalEntryDetail {
  entryId: string;
  period: string;
  entryDate: string;
  description: string;
  status: 'draft' | 'posted';
  draftVersion: string;
  currency: string;
  sourceType: string;
  sourceId: string;
  sourceEvent: string;
  partyId: string | null;
  contractId: string | null;
  milestoneId: string | null;
  documentId: string | null;
  lines: Array<{
    lineId: string;
    lineNo: number;
    accountCode: string;
    accountName: string;
    direction: '借' | '贷';
    amountYuan: string;
    signedAmountYuan: string;
    memo: string | null;
  }>;
}

export function getJournalEntryDetail(handle: BookHandle, entryId: string): JournalEntryDetail {
  const header = handle.db
    .prepare(
      `SELECT id, period, entry_date, description, status, draft_version, currency,
              source_type, source_id, source_event, party_id, contract_id, milestone_id, document_id
       FROM journal_entries WHERE id = ?`,
    )
    .get(entryId) as
    | {
        id: string;
        period: string;
        entry_date: string;
        description: string;
        status: 'draft' | 'posted';
        draft_version: bigint;
        currency: string;
        source_type: string;
        source_id: string;
        source_event: string;
        party_id: string | null;
        contract_id: string | null;
        milestone_id: string | null;
        document_id: string | null;
      }
    | undefined;

  if (!header) {
    throw new Error(`journal entry not found: ${entryId}`);
  }

  const lines = handle.db
    .prepare(
      `SELECT jl.id, jl.line_no, jl.account_code, a.name AS account_name, jl.amount_cents, jl.memo
       FROM journal_lines jl
       JOIN accounts a ON a.code = jl.account_code
       WHERE jl.entry_id = ?
       ORDER BY jl.line_no`,
    )
    .all(entryId) as Array<{
    id: string;
    line_no: bigint;
    account_code: string;
    account_name: string;
    amount_cents: bigint;
    memo: string | null;
  }>;

  return {
    entryId: header.id,
    period: header.period,
    entryDate: header.entry_date,
    description: header.description,
    status: header.status,
    draftVersion: header.draft_version.toString(),
    currency: header.currency,
    sourceType: header.source_type,
    sourceId: header.source_id,
    sourceEvent: header.source_event,
    partyId: header.party_id,
    contractId: header.contract_id,
    milestoneId: header.milestone_id,
    documentId: header.document_id,
    lines: lines.map((l) => ({
      lineId: l.id,
      lineNo: Number(l.line_no),
      accountCode: l.account_code,
      accountName: l.account_name,
      direction: l.amount_cents > 0n ? '借' : '贷',
      amountYuan: formatCentsToYuan(l.amount_cents > 0n ? l.amount_cents : -l.amount_cents),
      signedAmountYuan: formatCentsToYuan(l.amount_cents),
      memo: l.memo,
    })),
  };
}

/**
 * Human-only discard/void of an unposted DRAFT journal entry.
 * Removes the draft and its lines so:
 *   1. Accounting period closing is unblocked.
 *   2. Any (source_type, source_id, source_event) key squatted by a wrong/AI draft is released.
 *   3. An immutable `journal_draft_voided` audit record is preserved in append-only audit_log.
 * Posted entries remain physically undeletable via SQLite triggers.
 */
export function voidDraftEntryHuman(
  handle: BookHandle,
  params: { entryId: string; reason: string },
  confirmation: HumanConfirmationToken,
): { entryId: string; voided: true; releasedSourceTriple: string } {
  assertHumanConfirmation(confirmation);
  const reason = params.reason.trim();
  if (!reason) {
    throw new Error('void reason is required');
  }

  return withWriteTransaction(handle.db, () => {
    const row = handle.db
      .prepare(
        `SELECT id, status, draft_version, period, description, source_type, source_id, source_event
         FROM journal_entries WHERE id = ?`,
      )
      .get(params.entryId) as
      | {
          id: string;
          status: string;
          draft_version: bigint;
          period: string;
          description: string;
          source_type: string;
          source_id: string;
          source_event: string;
        }
      | undefined;

    if (!row) {
      throw new Error(`draft entry not found: ${params.entryId}`);
    }
    if (row.status !== 'draft') {
      throw new Error(`cannot void entry ${params.entryId}: status is ${row.status} (posted entries must use reversal)`);
    }
    if (row.draft_version !== confirmation.expectedDraftVersion) {
      throw new Error(
        `draft version mismatch for ${params.entryId}: current=${row.draft_version.toString()}, confirmed=${confirmation.expectedDraftVersion.toString()}`,
      );
    }

    const totalRow = handle.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS debit_sum,
                COUNT(*) AS line_count
         FROM journal_lines WHERE entry_id = ?`,
      )
      .get(row.id) as { debit_sum: bigint; line_count: bigint };

    // Unbind any unposted draft expense_batches.erp_entry_id reference (including legacy two-step 'reimbursed' batches!)
    handle.db
      .prepare(`UPDATE expense_batches SET erp_entry_id = NULL WHERE erp_entry_id = ? AND status IN ('draft', 'reimbursed')`)
      .run(row.id);

    handle.db.prepare(`DELETE FROM journal_lines WHERE entry_id = ?`).run(row.id);
    handle.db.prepare(`DELETE FROM journal_entries WHERE id = ? AND status = 'draft'`).run(row.id);

    const releasedSourceTriple = `${row.source_type}|${row.source_id}|${row.source_event}`;
    writeAuditLog(handle, {
      eventType: 'journal_draft_voided',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'journal_entry',
      targetId: row.id,
      detail: {
        period: row.period,
        draftVersion: row.draft_version.toString(),
        description: row.description,
        totalDebitCents: totalRow.debit_sum.toString(),
        totalDebitYuan: formatCentsToYuan(totalRow.debit_sum),
        lineCount: Number(totalRow.line_count),
        releasedSourceTriple,
        reason,
        authContext: confirmation.authContext,
      },
    });

    return { entryId: row.id, voided: true, releasedSourceTriple };
  });
}

/**
 * Posts a draft entry using an independent HumanConfirmationToken bound to exact draftVersion.
 */
export function postDraftEntryHuman(
  handle: BookHandle,
  entryId: string,
  confirmation: HumanConfirmationToken,
): { entryId: string; status: 'posted'; postedAt: string; postedBy: string } {
  assertHumanConfirmation(confirmation);
  const postedAt = new Date().toISOString();

  return withWriteTransaction(handle.db, () => {
    const row = handle.db
      .prepare(`SELECT status, draft_version, period FROM journal_entries WHERE id = ?`)
      .get(entryId) as { status: string; draft_version: bigint; period: string } | undefined;

    if (!row) {
      throw new Error(`journal entry not found: ${entryId}`);
    }
    if (row.status === 'posted') {
      throw new Error(`journal entry ${entryId} is already posted`);
    }
    if (row.draft_version !== confirmation.expectedDraftVersion) {
      throw new Error(
        `draft version mismatch for ${entryId}: current=${row.draft_version.toString()}, confirmed=${confirmation.expectedDraftVersion.toString()}`,
      );
    }

    handle.db
      .prepare(
        `UPDATE journal_entries
         SET status = 'posted',
             posted_at = ?,
             posted_by = ?,
             posted_auth_context = ?,
             posted_draft_version = ?
         WHERE id = ?`,
      )
      .run(
        postedAt,
        confirmation.actorId,
        confirmation.authContext,
        confirmation.expectedDraftVersion,
        entryId,
      );

    writeAuditLog(handle, {
      eventType: 'journal_entry_posted',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'journal_entry',
      targetId: entryId,
      detail: {
        period: row.period,
        authContext: confirmation.authContext,
        draftVersion: confirmation.expectedDraftVersion.toString(),
      },
    });

    return { entryId, status: 'posted', postedAt, postedBy: confirmation.actorId };
  });
}

/**
 * Allocates a posted receipt/payment line against a posted receivable/payable item line.
 * Supports partial, multiple, and many-to-one allocations.
 * Enforces same book/party/currency and anti-over-allocation inside BEGIN IMMEDIATE + DB triggers.
 */
export function allocateSettlementHuman(
  handle: BookHandle,
  params: {
    direction: 'ar_receipt' | 'ap_payment';
    partyId: string;
    currency?: string;
    itemLineId: string;
    cashLineId: string;
    allocatedCents: bigint;
    allocatedDate: string;
    reason?: string;
  },
  confirmation: HumanConfirmationToken,
): string {
  assertHumanConfirmation(confirmation);
  assertAmountInBounds(params.allocatedCents, 'allocatedCents');
  if (params.allocatedCents <= 0n) {
    throw new Error('allocatedCents must be positive');
  }

  const id = `alloc_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const currency = params.currency ?? 'CNY';

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO settlement_allocations (
           id, book_id, kind, direction, party_id, currency,
           item_line_id, cash_line_id, allocated_cents, allocated_date,
           reason, created_at, created_by
         ) VALUES (?, ?, 'allocate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        handle.bookId,
        params.direction,
        params.partyId,
        currency,
        params.itemLineId,
        params.cashLineId,
        params.allocatedCents,
        params.allocatedDate,
        params.reason ?? null,
        now,
        confirmation.actorId,
      );

    writeAuditLog(handle, {
      eventType: 'settlement_allocated',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'settlement_allocation',
      targetId: id,
      detail: {
        direction: params.direction,
        allocatedCents: params.allocatedCents.toString(),
        allocatedDate: params.allocatedDate,
      },
    });
  });

  return id;
}

/**
 * Closes an open accounting period (blocks if any draft entries remain in that period).
 */
export function closePeriodHuman(
  handle: BookHandle,
  period: string,
  confirmation: HumanConfirmationToken,
): void {
  assertHumanConfirmation(confirmation);
  const now = new Date().toISOString();

  withWriteTransaction(handle.db, () => {
    const pRow = handle.db
      .prepare(`SELECT closed FROM accounting_periods WHERE period = ?`)
      .get(period) as { closed: bigint } | undefined;
    if (!pRow) {
      throw new Error(`accounting period not found: ${period}`);
    }
    if (pRow.closed === 1n) {
      throw new Error(`accounting period ${period} is already closed`);
    }

    const drafts = handle.db
      .prepare(`SELECT id FROM journal_entries WHERE period = ? AND status = 'draft'`)
      .all(period) as Array<{ id: string }>;
    if (drafts.length > 0) {
      throw new Error(
        `cannot close period ${period}; ${drafts.length} draft entries remain: ${drafts.map((d) => d.id).join(', ')}`,
      );
    }

    handle.db
      .prepare(
        `UPDATE accounting_periods SET closed = 1, closed_at = ?, closed_by = ? WHERE period = ?`,
      )
      .run(now, confirmation.actorId, period);

    writeAuditLog(handle, {
      eventType: 'accounting_period_closed',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'accounting_period',
      targetId: period,
      detail: { closedAt: now },
    });
  });
}

/**
 * Full accounting reversal in an open period:
 *   - Creates exact negated journal lines linked via reversal_of_entry_id (unique -> blocks duplicate reversal).
 *   - Inserts matching negative 'reverse' rows in settlement_allocations for all active allocations referencing original lines.
 *   - Historical/closed period remains completely unchanged.
 *   - Explicitly states: accounting reversal != tax red invoice, and does NOT rewrite tax period.
 */
export function reversePostedEntryHuman(
  handle: BookHandle,
  params: {
    originalEntryId: string;
    reversalPeriod: string;
    reversalDate: string;
    reason: string;
  },
  confirmation: HumanConfirmationToken,
): {
  reversalEntryId: string;
  reversedAllocationIds: string[];
  isTaxRedInvoice: false;
  notice: string;
} {
  assertHumanConfirmation(confirmation);
  if (!params.reason.trim()) {
    throw new Error('reversal reason is required');
  }

  return withWriteTransaction(handle.db, () => {
    const orig = handle.db
      .prepare(
        `SELECT id, book_id, period, status, currency, party_id, contract_id, milestone_id, document_id
         FROM journal_entries WHERE id = ?`,
      )
      .get(params.originalEntryId) as
      | {
          id: string;
          book_id: string;
          period: string;
          status: string;
          currency: string;
          party_id: string | null;
          contract_id: string | null;
          milestone_id: string | null;
          document_id: string | null;
        }
      | undefined;

    if (!orig) throw new Error(`original entry not found: ${params.originalEntryId}`);
    if (orig.status !== 'posted') {
      throw new Error(`only posted entries can be reversed (current=${orig.status})`);
    }

    const alreadyReversed = handle.db
      .prepare(`SELECT id FROM journal_entries WHERE reversal_of_entry_id = ?`)
      .get(orig.id) as { id: string } | undefined;
    if (alreadyReversed) {
      throw new Error(`entry ${orig.id} has already been reversed by ${alreadyReversed.id}`);
    }

    const origLines = handle.db
      .prepare(
        `SELECT id, account_code, party_id, currency, amount_cents, memo
         FROM journal_lines WHERE entry_id = ? ORDER BY line_no`,
      )
      .all(orig.id) as Array<{
      id: string;
      account_code: string;
      party_id: string | null;
      currency: string;
      amount_cents: bigint;
      memo: string | null;
    }>;

    const revLines = origLines.map((l) => ({
      accountCode: l.account_code,
      partyId: l.party_id,
      amountCents: -l.amount_cents,
      memo: `冲正: ${l.memo ?? l.account_code}`,
    }));

    const contentHash = computeEntryContentHash({
      period: params.reversalPeriod,
      entryDate: params.reversalDate,
      currency: orig.currency,
      partyId: orig.party_id,
      contractId: orig.contract_id,
      milestoneId: orig.milestone_id,
      documentId: orig.document_id,
      reversalOfEntryId: orig.id,
      lines: revLines.map((l) => ({
        accountCode: l.accountCode,
        partyId: l.partyId ?? orig.party_id,
        amountCents: l.amountCents,
      })),
    });

    const reversalEntryId = `je_rev_${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    // Insert draft first (trigger forbids direct posted insert)
    handle.db
      .prepare(
        `INSERT INTO journal_entries (
           id, book_id, period, entry_date, description, status, draft_version, content_hash,
           source_type, source_id, source_event, party_id, contract_id, milestone_id, document_id,
           currency, reversal_of_entry_id, reversal_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, 'draft', 1, ?, 'reversal', ?, 'full_reversal', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        reversalEntryId,
        handle.bookId,
        params.reversalPeriod,
        params.reversalDate,
        `全额会计冲正原凭证 ${orig.id}: ${params.reason}`,
        contentHash,
        orig.id,
        orig.party_id,
        orig.contract_id,
        orig.milestone_id,
        orig.document_id,
        orig.currency,
        orig.id,
        params.reason,
        now,
      );

    const insLine = handle.db.prepare(
      `INSERT INTO journal_lines (id, entry_id, line_no, account_code, party_id, currency, amount_cents, memo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    revLines.forEach((l, i) => {
      insLine.run(
        `jl_${randomUUID().slice(0, 12)}`,
        reversalEntryId,
        i + 1,
        l.accountCode,
        l.partyId ?? orig.party_id,
        orig.currency,
        l.amountCents,
        l.memo,
      );
    });

    // Post reversal entry with exact draft version 1n
    handle.db
      .prepare(
        `UPDATE journal_entries
         SET status = 'posted',
             posted_at = ?,
             posted_by = ?,
             posted_auth_context = ?,
             posted_draft_version = 1
         WHERE id = ?`,
      )
      .run(now, confirmation.actorId, confirmation.authContext, reversalEntryId);

    // Reverse any active settlement allocations touching lines of original entry
    const lineIds = origLines.map((l) => l.id);
    const placeholders = lineIds.map(() => '?').join(',');
    const allocs = handle.db
      .prepare(
        `SELECT id, direction, party_id, currency, item_line_id, cash_line_id, allocated_cents
         FROM settlement_allocations
         WHERE kind = 'allocate'
           AND (item_line_id IN (${placeholders}) OR cash_line_id IN (${placeholders}))
           AND NOT EXISTS (
             SELECT 1 FROM settlement_allocations rev WHERE rev.reversal_of_allocation_id = settlement_allocations.id
           )`,
      )
      .all(...lineIds, ...lineIds) as Array<{
      id: string;
      direction: 'ar_receipt' | 'ap_payment';
      party_id: string;
      currency: string;
      item_line_id: string;
      cash_line_id: string;
      allocated_cents: bigint;
    }>;

    const reversedAllocationIds: string[] = [];
    const insRevAlloc = handle.db.prepare(
      `INSERT INTO settlement_allocations (
         id, book_id, kind, direction, party_id, currency,
         item_line_id, cash_line_id, allocated_cents, allocated_date,
         reversal_of_allocation_id, reversal_entry_id, reason, created_at, created_by
       ) VALUES (?, ?, 'reverse', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const a of allocs) {
      const revAllocId = `alloc_rev_${randomUUID().slice(0, 10)}`;
      insRevAlloc.run(
        revAllocId,
        handle.bookId,
        a.direction,
        a.party_id,
        a.currency,
        a.item_line_id,
        a.cash_line_id,
        -a.allocated_cents,
        params.reversalDate,
        a.id,
        reversalEntryId,
        params.reason,
        now,
        confirmation.actorId,
      );
      reversedAllocationIds.push(revAllocId);
    }

    writeAuditLog(handle, {
      eventType: 'journal_entry_reversed',
      actorKind: 'human',
      actorId: confirmation.actorId,
      targetType: 'journal_entry',
      targetId: reversalEntryId,
      detail: {
        originalEntryId: orig.id,
        originalPeriod: orig.period,
        reversalPeriod: params.reversalPeriod,
        reversedAllocations: reversedAllocationIds.length,
      },
    });

    return {
      reversalEntryId,
      reversedAllocationIds,
      isTaxRedInvoice: false,
      notice:
        '会计冲正 ≠ 税务红字发票（红票），且不改写原纳税所属期；如已开具数电票，请另行通过官方电子税务局办理红冲确认。',
    };
  });
}

/**
 * Dynamically derives account balances from posted journal_lines ONLY (no redundant balance columns).
 * Optionally filtered to period <= asOfPeriod so historical period reports stay immutable after later reversals.
 */
export function getAccountBalances(
  handle: BookHandle,
  options?: { asOfPeriod?: string },
): Array<{ code: string; name: string; type: string; debitMinusCreditCents: bigint; yuan: string }> {
  const rows = options?.asOfPeriod
    ? (handle.db
        .prepare(
          `SELECT a.code, a.name, a.type,
                  COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.amount_cents ELSE 0 END), 0) AS bal
           FROM accounts a
           LEFT JOIN journal_lines jl ON jl.account_code = a.code
           LEFT JOIN journal_entries je ON je.id = jl.entry_id AND je.status = 'posted' AND je.period <= ?
           WHERE a.is_leaf = 1
           GROUP BY a.code, a.name, a.type
           ORDER BY a.code`,
        )
        .all(options.asOfPeriod) as Array<{ code: string; name: string; type: string; bal: bigint }>)
    : (handle.db
        .prepare(
          `SELECT a.code, a.name, a.type,
                  COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.amount_cents ELSE 0 END), 0) AS bal
           FROM accounts a
           LEFT JOIN journal_lines jl ON jl.account_code = a.code
           LEFT JOIN journal_entries je ON je.id = jl.entry_id AND je.status = 'posted'
           WHERE a.is_leaf = 1
           GROUP BY a.code, a.name, a.type
           ORDER BY a.code`,
        )
        .all() as Array<{ code: string; name: string; type: string; bal: bigint }>);

  return rows.map((r) => ({
    code: r.code,
    name: r.name,
    type: r.type,
    debitMinusCreditCents: r.bal,
    yuan: formatCentsToYuan(r.bal),
  }));
}

/**
 * Returns the four strictly separated numbers (never forced equal!):
 *   1. contractAmountYuan (CRM 合同金额)
 *   2. outstandingReceivableYuan (剩余应收 = posted AR debit items - net active allocations, >= 0)
 *   3. invoicedTotalYuan (已开票票面价税合计, from non-exception einvoice_out minus einvoice_red)
 *   4. collectedCashYuan (已收款资金到账, from posted bank/cash receipt AR credits)
 */
export function getFourNumbersSummary(
  handle: BookHandle,
  options?: { contractId?: string },
): {
  contractAmountYuan: string;
  outstandingReceivableYuan: string;
  unallocatedReceiptYuan: string;
  invoicedTotalYuan: string;
  collectedCashYuan: string;
  revenueExTaxYuan: string;
  outputTaxYuan: string;
  notice: string;
} {
  const ctrFilter = options?.contractId;

  const contractRow = ctrFilter
    ? (handle.db
        .prepare(`SELECT COALESCE(SUM(contract_amount_cents), 0) AS s FROM contracts WHERE id = ?`)
        .get(ctrFilter) as { s: bigint })
    : (handle.db
        .prepare(`SELECT COALESCE(SUM(contract_amount_cents), 0) AS s FROM contracts WHERE status != 'terminated'`)
        .get() as { s: bigint });

  // Posted AR debit lines (positive) represent recognized receivables (excluding reversed entries)
  const arItems = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT jl.id, jl.amount_cents
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents > 0
             AND je.contract_id = ?
             AND je.reversal_of_entry_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')`,
        )
        .all(ctrFilter) as Array<{ id: string; amount_cents: bigint }>)
    : (handle.db
        .prepare(
          `SELECT jl.id, jl.amount_cents
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents > 0
             AND je.reversal_of_entry_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')`,
        )
        .all() as Array<{ id: string; amount_cents: bigint }>);

  const allocSumStmt = handle.db.prepare(
    `SELECT COALESCE(SUM(allocated_cents), 0) AS s FROM settlement_allocations WHERE item_line_id = ?`,
  );
  let outstandingReceivableCents = 0n;
  for (const item of arItems) {
    const alloc = (allocSumStmt.get(item.id) as { s: bigint }).s;
    const rem = item.amount_cents - alloc;
    if (rem > 0n) outstandingReceivableCents += rem;
  }

  // Posted AR credit lines (negative) represent receipts (cash/offset collected against AR)
  const arReceipts = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT jl.id, ABS(jl.amount_cents) AS amt
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents < 0
             AND je.contract_id = ?
             AND je.reversal_of_entry_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')`,
        )
        .all(ctrFilter) as Array<{ id: string; amt: bigint }>)
    : (handle.db
        .prepare(
          `SELECT jl.id, ABS(jl.amount_cents) AS amt
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents < 0
             AND je.reversal_of_entry_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')`,
        )
        .all() as Array<{ id: string; amt: bigint }>);

  const cashAllocSumStmt = handle.db.prepare(
    `SELECT COALESCE(SUM(allocated_cents), 0) AS s FROM settlement_allocations WHERE cash_line_id = ?`,
  );
  let collectedCashCents = 0n;
  let unallocatedReceiptCents = 0n;
  for (const rc of arReceipts) {
    collectedCashCents += rc.amt;
    const used = (cashAllocSumStmt.get(rc.id) as { s: bigint }).s;
    const rem = rc.amt - used;
    if (rem > 0n) unallocatedReceiptCents += rem;
  }

  // Invoiced total from non-exception einvoice_out minus einvoice_red
  const invOutRow = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT COALESCE(SUM(total_inc_tax_cents), 0) AS s FROM documents
           WHERE doc_type = 'einvoice_out' AND status != 'exception' AND contract_id = ?`,
        )
        .get(ctrFilter) as { s: bigint })
    : (handle.db
        .prepare(
          `SELECT COALESCE(SUM(total_inc_tax_cents), 0) AS s FROM documents
           WHERE doc_type = 'einvoice_out' AND status != 'exception'`,
        )
        .get() as { s: bigint });

  const invRedRow = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT COALESCE(SUM(ABS(total_inc_tax_cents)), 0) AS s FROM documents
           WHERE doc_type = 'einvoice_red' AND status != 'exception' AND contract_id = ?`,
        )
        .get(ctrFilter) as { s: bigint })
    : (handle.db
        .prepare(
          `SELECT COALESCE(SUM(ABS(total_inc_tax_cents)), 0) AS s FROM documents
           WHERE doc_type = 'einvoice_red' AND status != 'exception'`,
        )
        .get() as { s: bigint });

  const invoicedTotalCents = invOutRow.s - invRedRow.s;

  // Revenue (credit normal -> negate signed sum) & output tax (2221.01 credit normal)
  const revRow = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT COALESCE(SUM(-jl.amount_cents), 0) AS s
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'revenue' AND je.contract_id = ?`,
        )
        .get(ctrFilter) as { s: bigint })
    : (handle.db
        .prepare(
          `SELECT COALESCE(SUM(-jl.amount_cents), 0) AS s
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.code = jl.account_code
           WHERE je.status = 'posted' AND a.ar_ap_kind = 'revenue'`,
        )
        .get() as { s: bigint });

  const taxRow = ctrFilter
    ? (handle.db
        .prepare(
          `SELECT COALESCE(SUM(-jl.amount_cents), 0) AS s
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           WHERE je.status = 'posted' AND jl.account_code = '2221.01' AND je.contract_id = ?`,
        )
        .get(ctrFilter) as { s: bigint })
    : (handle.db
        .prepare(
          `SELECT COALESCE(SUM(-jl.amount_cents), 0) AS s
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           WHERE je.status = 'posted' AND jl.account_code = '2221.01'`,
        )
        .get() as { s: bigint });

  return {
    contractAmountYuan: formatCentsToYuan(contractRow.s),
    outstandingReceivableYuan: formatCentsToYuan(outstandingReceivableCents),
    unallocatedReceiptYuan: formatCentsToYuan(unallocatedReceiptCents),
    invoicedTotalYuan: formatCentsToYuan(invoicedTotalCents),
    collectedCashYuan: formatCentsToYuan(collectedCashCents),
    revenueExTaxYuan: formatCentsToYuan(revRow.s),
    outputTaxYuan: formatCentsToYuan(taxRow.s),
    notice: '合同金额 ≠ 剩余应收 ≠ 已开票票面 ≠ 资金到账，四个数字独立派生、互不强制相等。',
  };
}

export interface CoverageCheckResult {
  missingEntries: Array<{
    kind: 'fulfilled_milestone' | 'document_exception' | 'unmatched_document';
    refId: string;
    detail: string;
  }>;
  draftEntriesPendingApproval: Array<{
    entryId: string;
    period: string;
    draftVersion: string;
    description: string;
    sourceTriple: string;
    lines: Array<{
      lineId: string;
      accountCode: string;
      accountName: string;
      direction: '借' | '贷';
      amountYuan: string;
      memo: string | null;
    }>;
  }>;
  informationalHints: Array<{
    kind: 'signed_unfulfilled_milestone';
    refId: string;
    detail: string;
  }>;
}

/**
 * Checks ledger coverage ONLY for facts that SHOULD be booked by rule
 * (fulfilled milestones, ingested receipts/tax vouchers, exception documents).
 * Signed but not-yet-fulfilled milestones are reported as informational hints ONLY,
 * NOT as missing ledger entries!
 */
export function ledgerCoverageCheck(handle: BookHandle): CoverageCheckResult {
  const missingEntries: CoverageCheckResult['missingEntries'] = [];
  const informationalHints: CoverageCheckResult['informationalHints'] = [];

  // Fulfilled milestones without any posted journal entry
  const fulfilled = handle.db
    .prepare(
      `SELECT m.id, m.title, m.amount_cents
       FROM contract_milestones m
       WHERE m.status = 'fulfilled'
         AND NOT EXISTS (
           SELECT 1 FROM journal_entries je
           WHERE je.milestone_id = m.id AND je.status = 'posted'
         )`,
    )
    .all() as Array<{ id: string; title: string; amount_cents: bigint }>;
  for (const m of fulfilled) {
    missingEntries.push({
      kind: 'fulfilled_milestone',
      refId: m.id,
      detail: `已确认履约里程碑「${m.title}」（¥${formatCentsToYuan(m.amount_cents)}）尚无已过账应收/收入凭证`,
    });
  }

  // Signed but unfulfilled milestones -> informational ONLY (NOT missing!)
  const pending = handle.db
    .prepare(
      `SELECT m.id, m.title, m.amount_cents
       FROM contract_milestones m
       JOIN contracts c ON c.id = m.contract_id
       WHERE m.status = 'pending' AND c.status IN ('signed', 'delivering')`,
    )
    .all() as Array<{ id: string; title: string; amount_cents: bigint }>;
  for (const m of pending) {
    informationalHints.push({
      kind: 'signed_unfulfilled_milestone',
      refId: m.id,
      detail: `待履约里程碑「${m.title}」（¥${formatCentsToYuan(m.amount_cents)}）尚未履约，不报缺账`,
    });
  }

  // Documents in exception queue
  const exceptions = handle.db
    .prepare(
      `SELECT id, doc_type, invoice_no, exception_reason FROM documents WHERE status = 'exception'`,
    )
    .all() as Array<{
    id: string;
    doc_type: string;
    invoice_no: string | null;
    exception_reason: string | null;
  }>;
  for (const d of exceptions) {
    missingEntries.push({
      kind: 'document_exception',
      refId: d.id,
      detail: `凭证 ${d.doc_type} ${d.invoice_no ?? d.id} 处于人工复核异常队列：${d.exception_reason ?? '未知原因'}`,
    });
  }

  // Ingested bank receipts without posted entry
  const unmatchedReceipts = handle.db
    .prepare(
      `SELECT d.id, d.dedup_key FROM documents d
       WHERE d.doc_type = 'bank_receipt' AND d.status = 'ingested'
         AND NOT EXISTS (
           SELECT 1 FROM journal_entries je WHERE je.document_id = d.id AND je.status = 'posted'
         )`,
    )
    .all() as Array<{ id: string; dedup_key: string }>;
  for (const r of unmatchedReceipts) {
    missingEntries.push({
      kind: 'unmatched_document',
      refId: r.id,
      detail: `银行回单 ${r.dedup_key} 已导入但尚未匹配/过账`,
    });
  }

  // Pending drafts awaiting human confirmation (include full line amounts & accounts for review)
  const drafts = handle.db
    .prepare(
      `SELECT id, period, draft_version, description, source_type, source_id, source_event
       FROM journal_entries WHERE status = 'draft' ORDER BY created_at`,
    )
    .all() as Array<{
    id: string;
    period: string;
    draft_version: bigint;
    description: string;
    source_type: string;
    source_id: string;
    source_event: string;
  }>;

  const lineStmt = handle.db.prepare(
    `SELECT jl.id, jl.account_code, a.name AS account_name, jl.amount_cents, jl.memo
     FROM journal_lines jl
     JOIN accounts a ON a.code = jl.account_code
     WHERE jl.entry_id = ?
     ORDER BY jl.line_no`,
  );

  return {
    missingEntries,
    draftEntriesPendingApproval: drafts.map((d) => {
      const lines = lineStmt.all(d.id) as Array<{
        id: string;
        account_code: string;
        account_name: string;
        amount_cents: bigint;
        memo: string | null;
      }>;
      return {
        entryId: d.id,
        period: d.period,
        draftVersion: d.draft_version.toString(),
        description: d.description,
        sourceTriple: `${d.source_type}|${d.source_id}|${d.source_event}`,
        lines: lines.map((l) => ({
          lineId: l.id,
          accountCode: l.account_code,
          accountName: l.account_name,
          direction: l.amount_cents > 0n ? '借' : '贷',
          amountYuan: formatCentsToYuan(l.amount_cents > 0n ? l.amount_cents : -l.amount_cents),
          memo: l.memo,
        })),
      };
    }),
    informationalHints,
  };
}

export function writeAuditLog(
  handle: BookHandle,
  event: {
    eventType: string;
    actorKind: 'human' | 'system' | 'mcp_tool';
    actorId: string;
    targetType: string;
    targetId: string;
    detail: Record<string, unknown>;
  },
): void {
  handle.db
    .prepare(
      `INSERT INTO audit_log (book_id, event_type, actor_kind, actor_id, target_type, target_id, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      handle.bookId,
      event.eventType,
      event.actorKind,
      event.actorId,
      event.targetType,
      event.targetId,
      JSON.stringify(event.detail),
      new Date().toISOString(),
    );
}

/**
 * Registers a bank receipt voucher with namespace dedup ('bank_acct_txn').
 * Does NOT book revenue!
 */
export function recordBankReceipt(
  handle: BookHandle,
  params: {
    bankCode: string;
    accountTail: string;
    txnId: string;
    receiptDate: string;
    amountCents: bigint;
    currency?: string;
    contractId?: string;
    milestoneId?: string;
  },
): { documentId: string; status: 'ingested' | 'matched' | 'exception'; dedupHit: boolean } {
  assertAmountInBounds(params.amountCents, 'receipt.amountCents');
  if (params.amountCents <= 0n) throw new Error('receipt amountCents must be positive');
  const dedupKey = `${params.bankCode.trim()}|${params.accountTail.trim()}|${params.txnId.trim()}`;
  const currency = params.currency ?? 'CNY';
  const contentHash = createHash('sha256')
    .update(JSON.stringify({ dedupKey, receiptDate: params.receiptDate, amountCents: params.amountCents.toString(), currency }))
    .digest('hex');

  return withWriteTransaction(handle.db, () => {
    const existing = handle.db
      .prepare(
        `SELECT id, content_hash, status FROM documents
         WHERE doc_type = 'bank_receipt' AND dedup_namespace = 'bank_acct_txn' AND dedup_key = ?`,
      )
      .get(dedupKey) as
      | { id: string; content_hash: string; status: 'ingested' | 'matched' | 'exception' }
      | undefined;

    if (existing) {
      if (existing.content_hash !== contentHash) {
        handle.db
          .prepare(`UPDATE documents SET status = 'exception', exception_reason = ? WHERE id = ?`)
          .run('同流水号不同金额或日期冲突，须人工复核', existing.id);
        return { documentId: existing.id, status: 'exception', dedupHit: true };
      }
      return { documentId: existing.id, status: existing.status, dedupHit: true };
    }

    const docId = `doc_${randomUUID().slice(0, 12)}`;
    handle.db
      .prepare(
        `INSERT INTO documents (
           id, book_id, contract_id, milestone_id, doc_type, dedup_namespace, dedup_key,
           issue_date, total_inc_tax_cents, currency, raw_format, verification_status,
           usage_confirm_status, status, content_hash, parsed_json, created_at
         ) VALUES (?, ?, ?, ?, 'bank_receipt', 'bank_acct_txn', ?, ?, ?, ?, 'manual', 'not_applicable', 'not_applicable', 'ingested', ?, ?, ?)`,
      )
      .run(
        docId,
        handle.bookId,
        params.contractId ?? null,
        params.milestoneId ?? null,
        dedupKey,
        params.receiptDate,
        params.amountCents,
        currency,
        contentHash,
        JSON.stringify({ receiptDate: params.receiptDate, amountYuan: formatCentsToYuan(params.amountCents), currency }),
        new Date().toISOString(),
      );
    return { documentId: docId, status: 'ingested', dedupHit: false };
  });
}
