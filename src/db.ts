import { DatabaseSync, backup } from 'node:sqlite';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export const SCHEMA_VERSION = '2';
export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export class RetryableLockError extends Error {
  readonly code = 'SQLITE_BUSY_RETRYABLE';
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'RetryableLockError';
  }
}

export class DbConstraintError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'DbConstraintError';
  }
}

export function isSqliteBusyError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const errcode = (err as { errcode?: number }).errcode;
  if (errcode === 5 || errcode === 6) return true; // SQLITE_BUSY = 5, SQLITE_LOCKED = 6
  const msg = err.message.toUpperCase();
  return (
    msg.includes('DATABASE IS LOCKED') ||
    msg.includes('DATABASE TABLE IS LOCKED') ||
    msg.includes('SQLITE_BUSY') ||
    msg.includes('SQLITE_LOCKED')
  );
}

/**
 * Hardens directory permissions on POSIX; no-op best effort on Windows NTFS.
 */
export function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      chmodSync(dirPath, 0o700);
    } catch {
      // Best effort on unusual filesystems
    }
  }
}

export function ensurePrivateFile(filePath: string): void {
  if (process.platform !== 'win32' && existsSync(filePath)) {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best effort
    }
  }
}

export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

export interface BookHandle {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly bookId: string;
  close(): void;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS company_profile (
  book_id TEXT PRIMARY KEY,
  legal_name TEXT NOT NULL,
  tax_id TEXT,
  taxpayer_type TEXT NOT NULL CHECK(taxpayer_type IN ('small_scale', 'general')),
  filing_cycle TEXT NOT NULL CHECK(filing_cycle IN ('monthly', 'quarterly')),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  region TEXT,
  created_at TEXT NOT NULL
) STRICT;

-- Rolling verified tax-period sales (NOT invoice face value!) for 5M threshold advisory.
CREATE TABLE IF NOT EXISTS tax_period_sales (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  tax_period TEXT NOT NULL,
  period_kind TEXT NOT NULL CHECK(period_kind IN ('monthly', 'quarterly')),
  revision_no INTEGER NOT NULL CHECK(revision_no >= 1),
  is_current INTEGER NOT NULL CHECK(is_current IN (0, 1)),
  verified_taxable_sales_ex_tax_cents INTEGER NOT NULL CHECK(verified_taxable_sales_ex_tax_cents >= 0),
  excluded_occasional_sales_cents INTEGER NOT NULL DEFAULT 0 CHECK(excluded_occasional_sales_cents >= 0),
  source_note TEXT NOT NULL,
  verified_by TEXT,
  is_amended INTEGER NOT NULL DEFAULT 0 CHECK(is_amended IN (0, 1)),
  recorded_at TEXT NOT NULL,
  UNIQUE(book_id, tax_period, revision_no)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_period_sales_current
  ON tax_period_sales(book_id, tax_period)
  WHERE is_current = 1;

CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('customer', 'vendor', 'both')),
  name TEXT NOT NULL,
  tax_id TEXT,
  taxpayer_type TEXT NOT NULL DEFAULT 'unknown' CHECK(taxpayer_type IN ('small_scale', 'general', 'unknown')),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  party_id TEXT NOT NULL REFERENCES parties(id),
  title TEXT NOT NULL,
  contract_amount_cents INTEGER NOT NULL CHECK(contract_amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  status TEXT NOT NULL CHECK(status IN ('draft', 'signed', 'delivering', 'completed', 'terminated')),
  background_ip_declared INTEGER NOT NULL DEFAULT 0 CHECK(background_ip_declared IN (0, 1)),
  legal_review_status TEXT NOT NULL DEFAULT 'not_reviewed' CHECK(legal_review_status IN ('not_reviewed', 'needs_attention', 'manual_review_required')),
  contract_sha256 TEXT,
  raw_text_rel_path TEXT,
  created_at TEXT NOT NULL
) STRICT;

-- Stable milestone IDs extracted from contracts (no JSON blob driving accounting).
CREATE TABLE IF NOT EXISTS contract_milestones (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  seq_no INTEGER NOT NULL CHECK(seq_no >= 1),
  title TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  recognition_rule TEXT NOT NULL,
  evidence_required TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'fulfilled', 'cancelled')),
  fulfilled_at TEXT,
  tax_obligation_date TEXT,
  evidence_ref TEXT,
  UNIQUE(contract_id, seq_no)
) STRICT;

CREATE TABLE IF NOT EXISTS controlled_imports (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('einvoice_xml', 'contract_text', 'bank_receipt_json')),
  original_filename TEXT NOT NULL,
  stored_rel_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  status TEXT NOT NULL CHECK(status IN ('registered', 'processed', 'exception')),
  exception_reason TEXT,
  created_at TEXT NOT NULL
) STRICT;

-- Voucher dedup is scoped by (doc_type, dedup_namespace, dedup_key), NOT file hash or global external_no.
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  contract_id TEXT REFERENCES contracts(id),
  milestone_id TEXT REFERENCES contract_milestones(id),
  doc_type TEXT NOT NULL CHECK(doc_type IN ('einvoice_out', 'einvoice_in', 'einvoice_red', 'bank_receipt', 'expense_receipt')),
  dedup_namespace TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  invoice_no TEXT,
  invoice_kind TEXT CHECK(invoice_kind IN ('normal', 'special', 'red_normal', 'red_special')),
  related_blue_invoice_no TEXT,
  issue_date TEXT,
  total_ex_tax_cents INTEGER,
  total_tax_cents INTEGER,
  total_inc_tax_cents INTEGER,
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  raw_format TEXT NOT NULL CHECK(raw_format IN ('xml', 'manual', 'pdf', 'ofd')),
  spec_version TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK(verification_status IN ('unverified', 'verified_external', 'failed', 'not_applicable')),
  usage_confirm_status TEXT NOT NULL DEFAULT 'not_confirmed' CHECK(usage_confirm_status IN ('not_confirmed', 'confirmed_deductible', 'confirmed_non_deductible', 'not_applicable')),
  status TEXT NOT NULL CHECK(status IN ('ingested', 'matched', 'exception')),
  exception_reason TEXT,
  content_hash TEXT NOT NULL,
  parsed_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(doc_type, dedup_namespace, dedup_key)
) STRICT;

-- Multi-format files belonging to the same logical voucher merge here.
CREATE TABLE IF NOT EXISTS document_artifacts (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  format TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_rel_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  created_at TEXT NOT NULL,
  UNIQUE(document_id, sha256)
) STRICT;

-- Line-level tax amounts and exemption semantics (no single invoice-level rate assumption).
CREATE TABLE IF NOT EXISTS document_lines (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  line_no INTEGER NOT NULL CHECK(line_no >= 1),
  item_name TEXT NOT NULL,
  tax_class_code TEXT,
  amount_ex_tax_cents INTEGER NOT NULL,
  tax_cents INTEGER NOT NULL,
  amount_inc_tax_cents INTEGER NOT NULL,
  tax_rate_bps INTEGER,
  tax_treatment TEXT NOT NULL CHECK(tax_treatment IN ('taxable', 'exempt', 'zero_rate', 'non_taxable', 'manual_review')),
  UNIQUE(document_id, line_no)
) STRICT;

CREATE TABLE IF NOT EXISTS accounts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit', 'credit')),
  parent_code TEXT REFERENCES accounts(code),
  is_leaf INTEGER NOT NULL CHECK(is_leaf IN (0, 1)),
  ar_ap_kind TEXT NOT NULL DEFAULT 'none' CHECK(ar_ap_kind IN ('ar', 'ap', 'cash', 'tax', 'revenue', 'expense', 'none'))
) STRICT;

CREATE TABLE IF NOT EXISTS accounting_periods (
  period TEXT PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0, 1)),
  closed_at TEXT,
  closed_by TEXT,
  CHECK(start_date <= end_date)
) STRICT;

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  period TEXT NOT NULL REFERENCES accounting_periods(period),
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft', 'posted')),
  draft_version INTEGER NOT NULL DEFAULT 1 CHECK(draft_version >= 1),
  content_hash TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(length(trim(source_type)) > 0),
  source_id TEXT NOT NULL CHECK(length(trim(source_id)) > 0),
  source_event TEXT NOT NULL CHECK(length(trim(source_event)) > 0),
  party_id TEXT REFERENCES parties(id),
  contract_id TEXT REFERENCES contracts(id),
  milestone_id TEXT REFERENCES contract_milestones(id),
  document_id TEXT REFERENCES documents(id),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  reversal_of_entry_id TEXT UNIQUE REFERENCES journal_entries(id),
  reversal_reason TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT,
  posted_by TEXT,
  posted_auth_context TEXT,
  posted_draft_version INTEGER,
  UNIQUE(source_type, source_id, source_event)
) STRICT;

-- Signed convention: positive = Debit (借), negative = Credit (贷).
CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  line_no INTEGER NOT NULL CHECK(line_no >= 1),
  account_code TEXT NOT NULL REFERENCES accounts(code),
  party_id TEXT REFERENCES parties(id),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(length(currency) = 3),
  amount_cents INTEGER NOT NULL CHECK(amount_cents != 0),
  memo TEXT,
  UNIQUE(entry_id, line_no)
) STRICT;

-- Append-only immutable settlement allocations between posted AR/AP items and cash/offset lines.
-- Supports partial, multiple, and many-to-one allocations; never relies on a paid boolean flag.
CREATE TABLE IF NOT EXISTS settlement_allocations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('allocate', 'reverse')),
  direction TEXT NOT NULL CHECK(direction IN ('ar_receipt', 'ap_payment')),
  party_id TEXT NOT NULL REFERENCES parties(id),
  currency TEXT NOT NULL CHECK(length(currency) = 3),
  item_line_id TEXT NOT NULL REFERENCES journal_lines(id),
  cash_line_id TEXT NOT NULL REFERENCES journal_lines(id),
  allocated_cents INTEGER NOT NULL CHECK(allocated_cents != 0),
  allocated_date TEXT NOT NULL,
  reversal_of_allocation_id TEXT UNIQUE REFERENCES settlement_allocations(id),
  reversal_entry_id TEXT REFERENCES journal_entries(id),
  reason TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL CHECK(length(trim(created_by)) > 0)
) STRICT;

CREATE TABLE IF NOT EXISTS review_findings (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  agent_domain TEXT NOT NULL CHECK(agent_domain IN ('legal', 'ip')),
  category TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('high', 'medium', 'uncertain', 'not_covered')),
  start_offset INTEGER NOT NULL CHECK(start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK(end_offset >= start_offset),
  excerpt TEXT NOT NULL,
  note TEXT NOT NULL,
  suggestion_gentle TEXT,
  suggestion_firm TEXT,
  disclaimer TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- Append-only audit log (MUST NOT store raw contract text, tax IDs, or bank account numbers).
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('human', 'system', 'mcp_tool')),
  actor_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- === V2 FULL EDITION: CRM, CONTRACT EXT, EXPENSE POOL & ELECTRONIC ARCHIVE ===

CREATE TABLE IF NOT EXISTS party_aliases (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  party_id TEXT NOT NULL REFERENCES parties(id),
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(book_id, normalized_alias)
) STRICT;

CREATE TABLE IF NOT EXISTS party_field_locks (
  party_id TEXT NOT NULL REFERENCES parties(id),
  field_name TEXT NOT NULL,
  value_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('human', 'doc', 'ai')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (party_id, field_name)
) STRICT;

CREATE TABLE IF NOT EXISTS party_timeline (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  party_id TEXT NOT NULL REFERENCES parties(id),
  event_type TEXT NOT NULL,
  field_name TEXT,
  old_value TEXT,
  new_value TEXT,
  source TEXT NOT NULL CHECK(source IN ('human', 'doc', 'ai')),
  relation TEXT NOT NULL CHECK(relation IN ('note', 'unchanged', 'supersedes', 'conflict')),
  summary TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS expense_batches (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  title TEXT NOT NULL,
  party_id TEXT REFERENCES parties(id),
  contract_id TEXT REFERENCES contracts(id),
  status TEXT NOT NULL CHECK(status IN ('draft', 'reimbursed', 'voided')),
  expense_category TEXT NOT NULL DEFAULT 'general_admin',
  total_ex_tax_cents INTEGER NOT NULL CHECK(total_ex_tax_cents >= 0),
  total_tax_cents INTEGER NOT NULL CHECK(total_tax_cents >= 0),
  total_inc_tax_cents INTEGER NOT NULL CHECK(total_inc_tax_cents >= 0),
  note TEXT,
  created_at TEXT NOT NULL,
  reimbursed_at TEXT,
  reimbursed_by TEXT,
  erp_entry_id TEXT REFERENCES journal_entries(id)
) STRICT;

-- Hard dedup at DB level: an invoice document can belong to at most one active/reimbursed expense batch!
CREATE TABLE IF NOT EXISTS expense_batch_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES expense_batches(id),
  document_id TEXT NOT NULL UNIQUE REFERENCES documents(id),
  amount_ex_tax_cents INTEGER NOT NULL,
  tax_cents INTEGER NOT NULL,
  amount_inc_tax_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- Immutable monthly electronic accounting archive bundle registry (single-set ready).
CREATE TABLE IF NOT EXISTS archive_bundles (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  archive_month TEXT NOT NULL,
  bundle_dir TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  authenticity_ok INTEGER NOT NULL CHECK(authenticity_ok IN (0, 1)),
  integrity_ok INTEGER NOT NULL CHECK(integrity_ok IN (0, 1)),
  usability_ok INTEGER NOT NULL CHECK(usability_ok IN (0, 1)),
  security_ok INTEGER NOT NULL CHECK(security_ok IN (0, 1)),
  paper_invoice_count INTEGER NOT NULL DEFAULT 0 CHECK(paper_invoice_count >= 0),
  report_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS trg_archive_no_update
BEFORE UPDATE ON archive_bundles
BEGIN
  SELECT RAISE(ABORT, 'archive_bundles records are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_archive_no_delete
BEFORE DELETE ON archive_bundles
BEGIN
  SELECT RAISE(ABORT, 'archive_bundles records are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_expense_batch_no_delete_reimbursed
BEFORE DELETE ON expense_batches
WHEN OLD.status = 'reimbursed'
BEGIN
  SELECT RAISE(ABORT, 'reimbursed expense batch is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_expense_batch_no_revert_reimbursed
BEFORE UPDATE ON expense_batches
WHEN OLD.status = 'reimbursed' AND NEW.status != 'reimbursed'
BEGIN
  SELECT RAISE(ABORT, 'reimbursed expense batch status cannot be reverted');
END;

-- === V2.1: APPEND-ONLY HUMAN-AI UNDERSTANDING TRACE ===
-- Keeps user_prompt, ai_understanding, and linked per-module changes locally (never logged to console/audit_log).

CREATE TABLE IF NOT EXISTS ai_interaction_traces (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  source_agent TEXT NOT NULL,
  user_prompt TEXT NOT NULL,
  ai_understanding TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ai_trace_changes (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL REFERENCES ai_interaction_traces(id),
  book_id TEXT NOT NULL,
  module_name TEXT NOT NULL CHECK(module_name IN ('CRM', '合同', '发票池', 'ERP')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action_label TEXT NOT NULL,
  before_value TEXT,
  after_value TEXT,
  status TEXT NOT NULL CHECK(status IN ('已写入', '待老板确认')),
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS trg_trace_no_update
BEFORE UPDATE ON ai_interaction_traces
BEGIN
  SELECT RAISE(ABORT, 'ai_interaction_traces is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_trace_no_delete
BEFORE DELETE ON ai_interaction_traces
BEGIN
  SELECT RAISE(ABORT, 'ai_interaction_traces is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_trace_change_no_update
BEFORE UPDATE ON ai_trace_changes
BEGIN
  SELECT RAISE(ABORT, 'ai_trace_changes is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_trace_change_no_delete
BEFORE DELETE ON ai_trace_changes
BEGIN
  SELECT RAISE(ABORT, 'ai_trace_changes is append-only');
END;

-- === V2.2: APPEND-ONLY INVOICE VERIFICATION RECEIPTS (NO CREDENTIALS STORED!) ===

CREATE TABLE IF NOT EXISTS invoice_verification_receipts (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id),
  invoice_no TEXT,
  channel TEXT NOT NULL CHECK(channel IN ('manual_official', 'tencent_cloud', 'aliyun_market')),
  state TEXT NOT NULL CHECK(state IN ('valid', 'cancelled', 'red_flushed', 'mismatch', 'error')),
  verified_by TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  receipt_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS trg_verify_receipt_no_update
BEFORE UPDATE ON invoice_verification_receipts
BEGIN
  SELECT RAISE(ABORT, 'invoice_verification_receipts is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_verify_receipt_no_delete
BEFORE DELETE ON invoice_verification_receipts
BEGIN
  SELECT RAISE(ABORT, 'invoice_verification_receipts is append-only');
END;

-- === DATABASE-LEVEL IMMUTABILITY & INTEGRITY TRIGGERS ===

-- 1. Forbid direct insert of posted journal entries (must start as draft).
CREATE TRIGGER IF NOT EXISTS trg_je_no_insert_posted
BEFORE INSERT ON journal_entries
WHEN NEW.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'direct insert of posted journal entry is forbidden; insert draft first');
END;

-- 2. Forbid updating already-posted journal entries.
CREATE TRIGGER IF NOT EXISTS trg_je_no_update_posted
BEFORE UPDATE ON journal_entries
WHEN OLD.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'posted journal entry is immutable; use full accounting reversal');
END;

-- 3. Enforce draft -> posted transition invariants at DB layer.
CREATE TRIGGER IF NOT EXISTS trg_je_validate_posting
BEFORE UPDATE ON journal_entries
WHEN OLD.status = 'draft' AND NEW.status = 'posted'
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM accounting_periods p
      WHERE p.period = NEW.period AND p.closed = 0
        AND NEW.entry_date BETWEEN p.start_date AND p.end_date
    )
    THEN RAISE(ABORT, 'cannot post into closed or missing period or mismatched entry_date')
  END;

  SELECT CASE
    WHEN NEW.posted_by IS NULL OR length(trim(NEW.posted_by)) = 0
      OR NEW.posted_auth_context IS NULL OR length(trim(NEW.posted_auth_context)) = 0
    THEN RAISE(ABORT, 'posting requires trusted posted_by and posted_auth_context')
  END;

  SELECT CASE
    WHEN NEW.posted_draft_version IS NULL OR NEW.posted_draft_version != OLD.draft_version
    THEN RAISE(ABORT, 'posting draft version mismatch; re-review draft before posting')
  END;

  SELECT CASE
    WHEN (SELECT COUNT(*) FROM journal_lines WHERE entry_id = OLD.id) < 2
    THEN RAISE(ABORT, 'posted entry requires at least 2 journal lines')
  END;

  SELECT CASE
    WHEN (SELECT COUNT(*) FROM journal_lines WHERE entry_id = OLD.id AND amount_cents = 0) > 0
    THEN RAISE(ABORT, 'journal lines must be non-zero')
  END;

  SELECT CASE
    WHEN (SELECT COALESCE(SUM(amount_cents), 0) FROM journal_lines WHERE entry_id = OLD.id) != 0
    THEN RAISE(ABORT, 'journal entry does not balance (sum of lines != 0)')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM journal_lines jl
      JOIN accounts a ON a.code = jl.account_code
      WHERE jl.entry_id = OLD.id AND a.is_leaf = 0
    ) > 0
    THEN RAISE(ABORT, 'journal lines must reference leaf accounts only')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM journal_lines jl
      WHERE jl.entry_id = OLD.id AND jl.currency != NEW.currency
    ) > 0
    THEN RAISE(ABORT, 'journal line currency mismatch with entry currency')
  END;

  SELECT CASE
    WHEN OLD.reversal_of_entry_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM journal_entries orig
      WHERE orig.id = OLD.reversal_of_entry_id AND orig.status = 'posted'
    )
    THEN RAISE(ABORT, 'reversal target entry must exist and be posted')
  END;
END;

-- 4. Draft edits must stay in open period and monotonically bump draft_version.
CREATE TRIGGER IF NOT EXISTS trg_je_validate_draft_update
BEFORE UPDATE ON journal_entries
WHEN OLD.status = 'draft' AND NEW.status = 'draft'
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM accounting_periods p WHERE p.period = NEW.period AND p.closed = 1)
    THEN RAISE(ABORT, 'cannot move draft into closed period')
  END;
  SELECT CASE
    WHEN NEW.draft_version != OLD.draft_version + 1
    THEN RAISE(ABORT, 'draft update must increment draft_version by 1')
  END;
END;

-- 5. Forbid deleting posted journal entries.
CREATE TRIGGER IF NOT EXISTS trg_je_no_delete_posted
BEFORE DELETE ON journal_entries
WHEN OLD.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'cannot delete posted journal entry');
END;

-- 6. Journal lines guards: no insert/update/delete on posted entries, no moving into posted, leaf only.
CREATE TRIGGER IF NOT EXISTS trg_jl_validate_insert
BEFORE INSERT ON journal_lines
BEGIN
  SELECT CASE
    WHEN (SELECT status FROM journal_entries WHERE id = NEW.entry_id) = 'posted'
    THEN RAISE(ABORT, 'cannot insert line into posted journal entry')
  END;
  SELECT CASE
    WHEN (SELECT is_leaf FROM accounts WHERE code = NEW.account_code) != 1
    THEN RAISE(ABORT, 'cannot post to non-leaf account')
  END;
  SELECT CASE
    WHEN NEW.amount_cents = 0
    THEN RAISE(ABORT, 'journal line amount must be non-zero')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_jl_validate_update
BEFORE UPDATE ON journal_lines
BEGIN
  SELECT CASE
    WHEN (SELECT status FROM journal_entries WHERE id = OLD.entry_id) = 'posted'
      OR (SELECT status FROM journal_entries WHERE id = NEW.entry_id) = 'posted'
    THEN RAISE(ABORT, 'cannot modify or move line on posted journal entry')
  END;
  SELECT CASE
    WHEN (SELECT is_leaf FROM accounts WHERE code = NEW.account_code) != 1
    THEN RAISE(ABORT, 'cannot use non-leaf account')
  END;
  SELECT CASE
    WHEN NEW.amount_cents = 0
    THEN RAISE(ABORT, 'journal line amount must be non-zero')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_jl_no_delete_posted
BEFORE DELETE ON journal_lines
BEGIN
  SELECT CASE
    WHEN (SELECT status FROM journal_entries WHERE id = OLD.entry_id) = 'posted'
    THEN RAISE(ABORT, 'cannot delete line from posted journal entry')
  END;
END;

-- 7. Accounting periods guards: no reopening/modifying/deleting closed periods; cannot close with drafts.
CREATE TRIGGER IF NOT EXISTS trg_period_no_update_closed
BEFORE UPDATE ON accounting_periods
WHEN OLD.closed = 1
BEGIN
  SELECT RAISE(ABORT, 'closed accounting period cannot be reopened or modified');
END;

CREATE TRIGGER IF NOT EXISTS trg_period_validate_close
BEFORE UPDATE ON accounting_periods
WHEN OLD.closed = 0 AND NEW.closed = 1
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM journal_entries je
      WHERE je.period = OLD.period AND je.status = 'draft'
    )
    THEN RAISE(ABORT, 'cannot close accounting period while draft entries remain')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_period_no_delete_closed
BEFORE DELETE ON accounting_periods
WHEN OLD.closed = 1
BEGIN
  SELECT RAISE(ABORT, 'closed accounting period cannot be deleted');
END;

-- 8. Accounts guard: key accounting meaning cannot be retroactively rewritten once used in posted lines.
CREATE TRIGGER IF NOT EXISTS trg_account_lock_meaning_when_used
BEFORE UPDATE ON accounts
WHEN (
  OLD.type != NEW.type
  OR OLD.normal_balance != NEW.normal_balance
  OR OLD.is_leaf != NEW.is_leaf
  OR OLD.ar_ap_kind != NEW.ar_ap_kind
) AND EXISTS (
  SELECT 1 FROM journal_lines jl
  JOIN journal_entries je ON je.id = jl.entry_id
  WHERE jl.account_code = OLD.code AND je.status = 'posted'
)
BEGIN
  SELECT RAISE(ABORT, 'cannot change accounting meaning of an account already used in posted entries');
END;

-- 9. Settlement allocations: append-only immutable + strict anti-over-allocation checks.
CREATE TRIGGER IF NOT EXISTS trg_alloc_no_update
BEFORE UPDATE ON settlement_allocations
BEGIN
  SELECT RAISE(ABORT, 'settlement allocations are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_alloc_no_delete
BEFORE DELETE ON settlement_allocations
BEGIN
  SELECT RAISE(ABORT, 'settlement allocations are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_alloc_validate_insert
BEFORE INSERT ON settlement_allocations
BEGIN
  -- Require both referenced lines to belong to posted entries
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE jl.id = NEW.item_line_id AND je.status = 'posted'
    ) OR NOT EXISTS (
      SELECT 1 FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE jl.id = NEW.cash_line_id AND je.status = 'posted'
    )
    THEN RAISE(ABORT, 'allocation lines must belong to posted journal entries')
  END;

  -- Require open period for allocated_date
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM accounting_periods p
      WHERE p.closed = 0 AND NEW.allocated_date BETWEEN p.start_date AND p.end_date
    )
    THEN RAISE(ABORT, 'allocation date must be in an open accounting period')
  END;

  -- Match party, currency, and book_id across item line, cash line, and allocation
  SELECT CASE
    WHEN (SELECT je.book_id FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.id = NEW.item_line_id) != NEW.book_id
      OR (SELECT je.book_id FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.id = NEW.cash_line_id) != NEW.book_id
      OR (SELECT COALESCE(jl.party_id, je.party_id) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.id = NEW.item_line_id) != NEW.party_id
      OR (SELECT COALESCE(jl.party_id, je.party_id) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.id = NEW.cash_line_id) != NEW.party_id
      OR (SELECT jl.currency FROM journal_lines jl WHERE jl.id = NEW.item_line_id) != NEW.currency
      OR (SELECT jl.currency FROM journal_lines jl WHERE jl.id = NEW.cash_line_id) != NEW.currency
    THEN RAISE(ABORT, 'allocation book_id, party_id, or currency mismatch')
  END;

  -- Validate 'allocate' rows (positive, right account signs, no over-allocation on either end)
  SELECT CASE
    WHEN NEW.kind = 'allocate' AND (
      NEW.allocated_cents <= 0
      OR NEW.reversal_of_allocation_id IS NOT NULL
      OR (NEW.direction = 'ar_receipt' AND (
        (SELECT a.ar_ap_kind FROM journal_lines jl JOIN accounts a ON a.code = jl.account_code WHERE jl.id = NEW.item_line_id) != 'ar'
        OR (SELECT jl.amount_cents FROM journal_lines jl WHERE jl.id = NEW.item_line_id) <= 0
        OR (SELECT a.ar_ap_kind FROM journal_lines jl JOIN accounts a ON a.code = jl.account_code WHERE jl.id = NEW.cash_line_id) != 'ar'
        OR (SELECT jl.amount_cents FROM journal_lines jl WHERE jl.id = NEW.cash_line_id) >= 0
      ))
      OR (NEW.direction = 'ap_payment' AND (
        (SELECT a.ar_ap_kind FROM journal_lines jl JOIN accounts a ON a.code = jl.account_code WHERE jl.id = NEW.item_line_id) != 'ap'
        OR (SELECT jl.amount_cents FROM journal_lines jl WHERE jl.id = NEW.item_line_id) >= 0
        OR (SELECT a.ar_ap_kind FROM journal_lines jl JOIN accounts a ON a.code = jl.account_code WHERE jl.id = NEW.cash_line_id) != 'ap'
        OR (SELECT jl.amount_cents FROM journal_lines jl WHERE jl.id = NEW.cash_line_id) <= 0
      ))
    )
    THEN RAISE(ABORT, 'invalid allocation direction, sign, or account type')
  END;

  -- Prevent over-allocation on item_line_id
  SELECT CASE
    WHEN NEW.kind = 'allocate' AND (
      (SELECT COALESCE(SUM(allocated_cents), 0) FROM settlement_allocations WHERE item_line_id = NEW.item_line_id) + NEW.allocated_cents
      > (SELECT ABS(amount_cents) FROM journal_lines WHERE id = NEW.item_line_id)
    )
    THEN RAISE(ABORT, 'over-allocation on receivable/payable item line blocked')
  END;

  -- Prevent over-allocation on cash_line_id
  SELECT CASE
    WHEN NEW.kind = 'allocate' AND (
      (SELECT COALESCE(SUM(allocated_cents), 0) FROM settlement_allocations WHERE cash_line_id = NEW.cash_line_id) + NEW.allocated_cents
      > (SELECT ABS(amount_cents) FROM journal_lines WHERE id = NEW.cash_line_id)
    )
    THEN RAISE(ABORT, 'over-allocation on receipt/payment line blocked')
  END;

  -- Validate 'reverse' rows
  SELECT CASE
    WHEN NEW.kind = 'reverse' AND (
      NEW.allocated_cents >= 0
      OR NEW.reversal_of_allocation_id IS NULL
      OR NEW.reversal_entry_id IS NULL
      OR NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.id = NEW.reversal_entry_id AND je.status = 'posted')
      OR NOT EXISTS (
        SELECT 1 FROM settlement_allocations orig
        WHERE orig.id = NEW.reversal_of_allocation_id
          AND orig.kind = 'allocate'
          AND orig.item_line_id = NEW.item_line_id
          AND orig.cash_line_id = NEW.cash_line_id
          AND orig.direction = NEW.direction
          AND orig.party_id = NEW.party_id
          AND orig.currency = NEW.currency
          AND orig.allocated_cents = -NEW.allocated_cents
      )
    )
    THEN RAISE(ABORT, 'invalid reversal allocation; must exactly negate original allocation and reference posted reversal entry')
  END;
END;

-- 10. Append-only audit log
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
`;

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function migrateSchemaV2(db: DatabaseSync): void {
  // Parties (CRM)
  ensureColumn(db, 'parties', 'stage', `TEXT NOT NULL DEFAULT 'lead'`);
  ensureColumn(db, 'parties', 'contact_name', `TEXT`);
  ensureColumn(db, 'parties', 'contact_title', `TEXT`);
  ensureColumn(db, 'parties', 'contact_phone', `TEXT`);
  ensureColumn(db, 'parties', 'contact_email', `TEXT`);
  ensureColumn(db, 'parties', 'invoice_title', `TEXT`);
  ensureColumn(db, 'parties', 'bank_name', `TEXT`);
  ensureColumn(db, 'parties', 'bank_account', `TEXT`);
  ensureColumn(db, 'parties', 'notes', `TEXT`);
  ensureColumn(db, 'parties', 'updated_at', `TEXT`);

  // Contracts (CLO / IP linkage)
  ensureColumn(db, 'contracts', 'contract_no', `TEXT`);
  ensureColumn(db, 'contracts', 'signed_date', `TEXT`);
  ensureColumn(db, 'contracts', 'notes', `TEXT`);
  ensureColumn(db, 'contracts', 'raw_text', `TEXT`);
  ensureColumn(db, 'contracts', 'ip_review_status', `TEXT NOT NULL DEFAULT 'not_reviewed'`);

  // Milestones
  ensureColumn(db, 'contract_milestones', 'due_date', `TEXT`);

  // Documents (Expense pool & buyer title check)
  ensureColumn(db, 'documents', 'party_id', `TEXT REFERENCES parties(id)`);
  ensureColumn(db, 'documents', 'buyer_name', `TEXT`);
  ensureColumn(db, 'documents', 'buyer_tax_id', `TEXT`);
  ensureColumn(db, 'documents', 'seller_name', `TEXT`);
  ensureColumn(db, 'documents', 'seller_tax_id', `TEXT`);
  ensureColumn(db, 'documents', 'source_channel', `TEXT NOT NULL DEFAULT 'controlled_import'`);
  ensureColumn(db, 'documents', 'is_paper_invoice', `INTEGER NOT NULL DEFAULT 0`);
  ensureColumn(db, 'documents', 'title_mismatch', `INTEGER NOT NULL DEFAULT 0`);
  ensureColumn(db, 'documents', 'title_mismatch_reason', `TEXT`);
  ensureColumn(db, 'documents', 'expense_category', `TEXT`);
  ensureColumn(db, 'documents', 'verify_state', `TEXT NOT NULL DEFAULT 'unverified'`);
  ensureColumn(db, 'documents', 'verify_channel', `TEXT`);
  ensureColumn(db, 'documents', 'verify_by', `TEXT`);
  ensureColumn(db, 'documents', 'verify_at', `TEXT`);
  ensureColumn(db, 'documents', 'verify_note', `TEXT`);
  ensureColumn(db, 'documents', 'verify_receipt_hash', `TEXT`);

  // Update schema_version marker if older
  const verRow = db
    .prepare(`SELECT value FROM schema_meta WHERE key = 'schema_version'`)
    .get() as { value: string } | undefined;
  if (verRow && verRow.value !== SCHEMA_VERSION) {
    db.prepare(`UPDATE schema_meta SET value = ? WHERE key = 'schema_version'`).run(SCHEMA_VERSION);
  }
}

export function openBook(
  dataDir: string,
  options?: { dbFilename?: string; bookId?: string; busyTimeoutMs?: number },
): BookHandle {
  ensurePrivateDir(dataDir);
  ensurePrivateDir(path.join(dataDir, 'imports'));
  ensurePrivateDir(path.join(dataDir, 'artifacts'));
  ensurePrivateDir(path.join(dataDir, 'exports'));
  ensurePrivateDir(path.join(dataDir, 'archives'));
  ensurePrivateDir(path.join(dataDir, 'mail-inbox'));

  const dbFilename = options?.dbFilename ?? 'ledger.sqlite';
  const dbPath = path.join(dataDir, dbFilename);
  const db = new DatabaseSync(dbPath, { readBigInts: true });
  const busyTimeout = options?.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;

  db.exec(`PRAGMA foreign_keys = ON;`);
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeout)};`);
  db.exec(`PRAGMA journal_mode = WAL;`);
  db.exec(`PRAGMA synchronous = FULL;`);
  db.exec(SCHEMA_SQL);
  migrateSchemaV2(db);
  ensurePrivateFile(dbPath);

  let bookId = options?.bookId ?? '';
  const row = db
    .prepare(`SELECT value FROM schema_meta WHERE key = 'book_id'`)
    .get() as { value: string } | undefined;

  if (row) {
    bookId = row.value;
  } else {
    bookId = bookId || `book_${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    withWriteTransaction(db, () => {
      const insertMeta = db.prepare(
        `INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?, ?)`,
      );
      insertMeta.run('book_id', bookId);
      insertMeta.run('schema_version', SCHEMA_VERSION);
      insertMeta.run('created_at', now);
    });
    const check = db
      .prepare(`SELECT value FROM schema_meta WHERE key = 'book_id'`)
      .get() as { value: string };
    bookId = check.value;
  }

  return {
    db,
    dbPath,
    dataDir,
    bookId,
    close() {
      db.close();
    },
  };
}

/**
 * Single write entry point using a short BEGIN IMMEDIATE transaction.
 * Converts SQLite lock contention into RetryableLockError.
 */
export function withWriteTransaction<T>(db: DatabaseSync, fn: () => T): T {
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    if (isSqliteBusyError(err)) {
      throw new RetryableLockError('database is locked by another writer; please retry', err);
    }
    throw err;
  }

  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure after aborted transaction
    }
    if (isSqliteBusyError(err)) {
      throw new RetryableLockError('database became locked during write; please retry', err);
    }
    throw err;
  }
}

export interface BackupManifest {
  format: 'merid-opcbot-backup-v1';
  book_id: string;
  schema_version: string;
  created_at: string;
  sqlite_file: string;
  sqlite_sha256: string;
  sqlite_bytes: number;
  originals: Array<{
    rel_path: string;
    sha256: string;
    bytes: number;
  }>;
}

/**
 * Performs a consistent SQLite online backup + copies all original artifacts & controlled imports.
 */
export async function backupBook(handle: BookHandle, backupDir: string): Promise<BackupManifest> {
  ensurePrivateDir(backupDir);
  const sqliteFile = 'ledger.sqlite';
  const backupDbPath = path.join(backupDir, sqliteFile);
  await backup(handle.db, backupDbPath);
  ensurePrivateFile(backupDbPath);

  const relPaths = new Set<string>();
  const artRows = handle.db
    .prepare(`SELECT stored_rel_path FROM document_artifacts ORDER BY stored_rel_path`)
    .all() as Array<{ stored_rel_path: string }>;
  for (const r of artRows) relPaths.add(r.stored_rel_path);

  const impRows = handle.db
    .prepare(`SELECT stored_rel_path FROM controlled_imports ORDER BY stored_rel_path`)
    .all() as Array<{ stored_rel_path: string }>;
  for (const r of impRows) relPaths.add(r.stored_rel_path);

  const originals: BackupManifest['originals'] = [];
  for (const rel of relPaths) {
    const src = resolveSafeSubpath(handle.dataDir, rel);
    if (!existsSync(src)) {
      throw new DbConstraintError(`missing original file during backup: ${rel}`);
    }
    const dst = resolveSafeSubpath(backupDir, rel);
    ensurePrivateDir(path.dirname(dst));
    copyFileSync(src, dst);
    ensurePrivateFile(dst);
    const stat = statSync(dst);
    originals.push({
      rel_path: rel.replaceAll('\\', '/'),
      sha256: sha256File(dst),
      bytes: stat.size,
    });
  }

  const dbStat = statSync(backupDbPath);
  const manifest: BackupManifest = {
    format: 'merid-opcbot-backup-v1',
    book_id: handle.bookId,
    schema_version: SCHEMA_VERSION,
    created_at: new Date().toISOString(),
    sqlite_file: sqliteFile,
    sqlite_sha256: sha256File(backupDbPath),
    sqlite_bytes: dbStat.size,
    originals,
  };
  writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

/**
 * Restores a backup into a target directory and verifies SHA-256 hashes + SQLite integrity_check.
 */
export function restoreBook(backupDir: string, targetDataDir: string): {
  manifest: BackupManifest;
  integrityCheck: string;
  verifiedOriginals: number;
} {
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new DbConstraintError('backup manifest.json not found');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BackupManifest;
  if (manifest.format !== 'merid-opcbot-backup-v1') {
    throw new DbConstraintError(`unsupported backup format: ${String(manifest.format)}`);
  }

  const srcDb = resolveSafeSubpath(backupDir, manifest.sqlite_file);
  const actualDbHash = sha256File(srcDb);
  if (actualDbHash !== manifest.sqlite_sha256) {
    throw new DbConstraintError('backup SQLite SHA-256 verification failed');
  }

  ensurePrivateDir(targetDataDir);
  const dstDb = resolveSafeSubpath(targetDataDir, manifest.sqlite_file);
  copyFileSync(srcDb, dstDb);
  ensurePrivateFile(dstDb);

  for (const item of manifest.originals) {
    const src = resolveSafeSubpath(backupDir, item.rel_path);
    const actualHash = sha256File(src);
    if (actualHash !== item.sha256) {
      throw new DbConstraintError(`backup original SHA-256 mismatch: ${item.rel_path}`);
    }
    const dst = resolveSafeSubpath(targetDataDir, item.rel_path);
    ensurePrivateDir(path.dirname(dst));
    copyFileSync(src, dst);
    ensurePrivateFile(dst);
  }

  const checkDb = new DatabaseSync(dstDb, { readBigInts: true });
  try {
    checkDb.exec('PRAGMA foreign_keys = ON;');
    const ic = checkDb.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
    if (ic.integrity_check !== 'ok') {
      throw new DbConstraintError(`restored DB integrity_check failed: ${ic.integrity_check}`);
    }
    const fkRows = checkDb.prepare('PRAGMA foreign_key_check;').all();
    if (fkRows.length > 0) {
      throw new DbConstraintError(`restored DB foreign_key_check failed: ${fkRows.length} issue(s)`);
    }
    return {
      manifest,
      integrityCheck: ic.integrity_check,
      verifiedOriginals: manifest.originals.length,
    };
  } finally {
    checkDb.close();
  }
}

/**
 * Ensures relative path stays strictly inside baseDir (no path traversal / absolute escape).
 */
export function resolveSafeSubpath(baseDir: string, relPath: string): string {
  if (path.isAbsolute(relPath)) {
    throw new DbConstraintError(`absolute paths are forbidden: ${relPath}`);
  }
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relPath);
  const baseWithSep = normalizedBase.endsWith(path.sep)
    ? normalizedBase
    : normalizedBase + path.sep;
  if (resolved !== normalizedBase && !resolved.startsWith(baseWithSep)) {
    throw new DbConstraintError(`path traversal blocked: ${relPath}`);
  }
  return resolved;
}
