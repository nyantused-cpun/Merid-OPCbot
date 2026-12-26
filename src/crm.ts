/**
 * CRM Customer & Counterparty module (independent clean implementation).
 *
 * Design principles:
 *   - Unified SQLite single source of truth (shares `parties` table with ERP ledger).
 *   - Normalized name + alias deduplication to prevent duplicate customer cards.
 *   - Field provenance lock (`source: 'human' | 'doc' | 'ai'`):
 *       When AI (or lower-priority source) attempts to write a different value to a
 *       `human`-confirmed field, the existing value is NEVER silently overwritten;
 *       instead a `conflict` entry is appended to `party_timeline` for human decision.
 *   - Per-customer real net profit calculation combining contracts, recognized revenue,
 *     collected cash, and reimbursed expense invoices linked to this customer.
 */

import { randomUUID } from 'node:crypto';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import { formatCentsToYuan } from './money.js';
import { writeAuditLog } from './ledger.js';

export type FieldSource = 'human' | 'doc' | 'ai';
export type PartyStage = 'lead' | 'active' | 'won' | 'paused' | 'archived';

const SOURCE_RANK: Record<FieldSource, number> = {
  ai: 1,
  doc: 2,
  human: 3,
};

const LOCKABLE_FIELDS = [
  'name',
  'tax_id',
  'taxpayer_type',
  'stage',
  'contact_name',
  'contact_title',
  'contact_phone',
  'contact_email',
  'invoice_title',
  'bank_name',
  'bank_account',
  'notes',
] as const;

export type LockablePartyField = (typeof LOCKABLE_FIELDS)[number];

export function normalizePartyName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s()（）[\]【】·.,，。'"“”‘’\-_]/g, '')
    .replace(/(有限公司|有限责任公司|股份有限公司|工作室|商行)$/u, '');
}

export interface DuplicateCandidate {
  partyId: string;
  name: string;
  matchedOn: 'name' | 'alias' | 'tax_id';
  matchedValue: string;
}

export function findDuplicateParties(
  handle: BookHandle,
  params: { name: string; aliases?: string[]; taxId?: string | null },
): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];
  const seen = new Set<string>();
  const targetNorms = new Set<string>();
  const baseNorm = normalizePartyName(params.name);
  if (baseNorm.length > 0) targetNorms.add(baseNorm);
  for (const a of params.aliases ?? []) {
    const na = normalizePartyName(a);
    if (na.length > 0) targetNorms.add(na);
  }

  const parties = handle.db
    .prepare(`SELECT id, name, tax_id FROM parties`)
    .all() as Array<{ id: string; name: string; tax_id: string | null }>;

  const normTax = params.taxId?.trim().toUpperCase() || '';

  for (const p of parties) {
    if (normTax && p.tax_id && p.tax_id.trim().toUpperCase() === normTax) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        candidates.push({
          partyId: p.id,
          name: p.name,
          matchedOn: 'tax_id',
          matchedValue: params.taxId!.trim(),
        });
      }
      continue;
    }
    const pn = normalizePartyName(p.name);
    if (pn.length > 0 && targetNorms.has(pn)) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        candidates.push({ partyId: p.id, name: p.name, matchedOn: 'name', matchedValue: p.name });
      }
    }
  }

  const aliasRows = handle.db
    .prepare(
      `SELECT pa.party_id, pa.alias, pa.normalized_alias, p.name
       FROM party_aliases pa
       JOIN parties p ON p.id = pa.party_id`,
    )
    .all() as Array<{ party_id: string; alias: string; normalized_alias: string; name: string }>;

  for (const r of aliasRows) {
    if (targetNorms.has(r.normalized_alias) && !seen.has(r.party_id)) {
      seen.add(r.party_id);
      candidates.push({
        partyId: r.party_id,
        name: r.name,
        matchedOn: 'alias',
        matchedValue: r.alias,
      });
    }
  }

  return candidates;
}

export class DuplicatePartyError extends Error {
  readonly code = 'DUPLICATE_PARTY';
  readonly candidates: DuplicateCandidate[];
  constructor(message: string, candidates: DuplicateCandidate[]) {
    super(message);
    this.name = 'DuplicatePartyError';
    this.candidates = candidates;
  }
}

export interface CreateCustomerInput {
  id?: string;
  kind?: 'customer' | 'vendor' | 'both';
  name: string;
  aliases?: string[];
  taxId?: string | null;
  taxpayerType?: 'small_scale' | 'general' | 'unknown';
  stage?: PartyStage;
  contactName?: string | null;
  contactTitle?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  invoiceTitle?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  notes?: string | null;
  source?: FieldSource;
  allowDuplicate?: boolean;
}

export function createCustomer(handle: BookHandle, input: CreateCustomerInput): string {
  const name = input.name.trim();
  if (!name) throw new Error('customer name is required');

  const dups = findDuplicateParties(handle, {
    name,
    ...(input.aliases ? { aliases: input.aliases } : {}),
    taxId: input.taxId ?? null,
  });
  if (dups.length > 0 && !input.allowDuplicate) {
    throw new DuplicatePartyError(
      `发现同名/别名/同税号客户「${dups[0]!.name}」（匹配项：${dups[0]!.matchedValue}），已阻止重复建卡`,
      dups,
    );
  }

  const id = input.id ?? `pty_${randomUUID().slice(0, 12)}`;
  const source: FieldSource = input.source ?? 'human';
  const now = new Date().toISOString();

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO parties (
           id, book_id, kind, name, tax_id, taxpayer_type,
           stage, contact_name, contact_title, contact_phone, contact_email,
           invoice_title, bank_name, bank_account, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        handle.bookId,
        input.kind ?? 'customer',
        name,
        input.taxId?.trim() || null,
        input.taxpayerType ?? 'unknown',
        input.stage ?? 'lead',
        input.contactName?.trim() || null,
        input.contactTitle?.trim() || null,
        input.contactPhone?.trim() || null,
        input.contactEmail?.trim() || null,
        input.invoiceTitle?.trim() || name,
        input.bankName?.trim() || null,
        input.bankAccount?.trim() || null,
        input.notes?.trim() || null,
        now,
        now,
      );

    // Record provenance locks for initially supplied non-empty fields
    const lockStmt = handle.db.prepare(
      `INSERT INTO party_field_locks (party_id, field_name, value_json, source, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const initialFields: Partial<Record<LockablePartyField, string | null | undefined>> = {
      name,
      tax_id: input.taxId?.trim() || null,
      taxpayer_type: input.taxpayerType ?? 'unknown',
      stage: input.stage ?? 'lead',
      contact_name: input.contactName?.trim() || null,
      contact_title: input.contactTitle?.trim() || null,
      contact_phone: input.contactPhone?.trim() || null,
      contact_email: input.contactEmail?.trim() || null,
      invoice_title: input.invoiceTitle?.trim() || name,
      bank_name: input.bankName?.trim() || null,
      bank_account: input.bankAccount?.trim() || null,
      notes: input.notes?.trim() || null,
    };
    for (const [k, v] of Object.entries(initialFields)) {
      if (v !== null && v !== undefined && v !== '') {
        lockStmt.run(id, k, JSON.stringify(v), source, now);
      }
    }

    // Aliases
    const insAlias = handle.db.prepare(
      `INSERT OR IGNORE INTO party_aliases (id, book_id, party_id, alias, normalized_alias, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const rawAlias of input.aliases ?? []) {
      const a = rawAlias.trim();
      const na = normalizePartyName(a);
      if (a && na) {
        insAlias.run(`ali_${randomUUID().slice(0, 10)}`, handle.bookId, id, a, na, now);
      }
    }

    // Timeline creation entry
    handle.db
      .prepare(
        `INSERT INTO party_timeline (
           id, book_id, party_id, event_type, source, relation, summary, resolved, created_at
         ) VALUES (?, ?, ?, 'created', ?, 'note', ?, 1, ?)`,
      )
      .run(`ptl_${randomUUID().slice(0, 10)}`, handle.bookId, id, source, `新建客户档案（来源：${source}）`, now);

    writeAuditLog(handle, {
      eventType: 'crm_party_created',
      actorKind: source === 'human' ? 'human' : 'mcp_tool',
      actorId: source === 'human' ? 'local_operator' : 'mcp_stdio',
      targetType: 'party',
      targetId: id,
      detail: { kind: input.kind ?? 'customer', stage: input.stage ?? 'lead', source },
    });
  });

  return id;
}

export function addPartyAlias(handle: BookHandle, partyId: string, alias: string): void {
  const trimmed = alias.trim();
  const norm = normalizePartyName(trimmed);
  if (!trimmed || !norm) throw new Error('invalid alias');
  withWriteTransaction(handle.db, () => {
    const existing = handle.db
      .prepare(`SELECT party_id FROM party_aliases WHERE book_id = ? AND normalized_alias = ?`)
      .get(handle.bookId, norm) as { party_id: string } | undefined;
    if (existing && existing.party_id !== partyId) {
      throw new Error(`别名「${trimmed}」已被其他客户使用`);
    }
    handle.db
      .prepare(
        `INSERT OR IGNORE INTO party_aliases (id, book_id, party_id, alias, normalized_alias, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(`ali_${randomUUID().slice(0, 10)}`, handle.bookId, partyId, trimmed, norm, new Date().toISOString());
  });
}

export interface FieldUpdateResult {
  partyId: string;
  fieldName: LockablePartyField;
  relation: 'unchanged' | 'supersedes' | 'conflict';
  applied: boolean;
  currentValue: string | null;
  proposedValue: string | null;
  lockedBySource: FieldSource | null;
  timelineId: string;
  notice: string;
}

/**
 * Updates a single customer field honoring the `human > doc > ai` provenance lock.
 * AI/doc writes of a different value against a higher-rank locked field are recorded
 * as `conflict` timeline entries and NEVER overwrite the locked value!
 */
export function updateCustomerField(
  handle: BookHandle,
  params: {
    partyId: string;
    fieldName: LockablePartyField;
    value: string | null;
    source: FieldSource;
    reason?: string;
  },
): FieldUpdateResult {
  if (!LOCKABLE_FIELDS.includes(params.fieldName)) {
    throw new Error(`unsupported CRM field: ${params.fieldName}`);
  }
  const proposed = params.value === null ? null : params.value.trim();
  const now = new Date().toISOString();

  return withWriteTransaction(handle.db, () => {
    const row = handle.db
      .prepare(`SELECT * FROM parties WHERE id = ?`)
      .get(params.partyId) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`party not found: ${params.partyId}`);

    const currentRaw = row[params.fieldName];
    const current = currentRaw === null || currentRaw === undefined ? null : String(currentRaw);

    const lock = handle.db
      .prepare(`SELECT source, value_json FROM party_field_locks WHERE party_id = ? AND field_name = ?`)
      .get(params.partyId, params.fieldName) as { source: FieldSource; value_json: string } | undefined;

    const lockedSource = lock?.source ?? null;

    if (current === proposed) {
      const timelineId = `ptl_${randomUUID().slice(0, 10)}`;
      handle.db
        .prepare(
          `INSERT INTO party_timeline (
             id, book_id, party_id, event_type, field_name, old_value, new_value,
             source, relation, summary, resolved, created_at
           ) VALUES (?, ?, ?, 'field_update', ?, ?, ?, ?, 'unchanged', ?, 1, ?)`,
        )
        .run(
          timelineId,
          handle.bookId,
          params.partyId,
          params.fieldName,
          current,
          proposed,
          params.source,
          `字段 ${params.fieldName} 值未变化（来源：${params.source}）`,
          now,
        );
      return {
        partyId: params.partyId,
        fieldName: params.fieldName,
        relation: 'unchanged',
        applied: false,
        currentValue: current,
        proposedValue: proposed,
        lockedBySource: lockedSource,
        timelineId,
        notice: '值与当前记录一致，未产生变更。',
      };
    }

    // Enforce human > doc > ai lock (including explicitly cleared human fields!)
    if (
      lockedSource !== null &&
      SOURCE_RANK[params.source] < SOURCE_RANK[lockedSource]
    ) {
      const timelineId = `ptl_${randomUUID().slice(0, 10)}`;
      const summary = `冲突待确认：${params.source} 提议将「${params.fieldName}」改为「${proposed ?? ''}」，但当前已由 ${lockedSource} 确权锁定，已保留原值。${params.reason ? ` 备注：${params.reason}` : ''}`;
      handle.db
        .prepare(
          `INSERT INTO party_timeline (
             id, book_id, party_id, event_type, field_name, old_value, new_value,
             source, relation, summary, resolved, created_at
           ) VALUES (?, ?, ?, 'field_conflict', ?, ?, ?, ?, 'conflict', ?, 0, ?)`,
        )
        .run(
          timelineId,
          handle.bookId,
          params.partyId,
          params.fieldName,
          current,
          proposed,
          params.source,
          summary,
          now,
        );
      writeAuditLog(handle, {
        eventType: 'crm_field_conflict_blocked',
        actorKind: params.source === 'human' ? 'human' : 'mcp_tool',
        actorId: params.source === 'human' ? 'local_operator' : 'mcp_stdio',
        targetType: 'party',
        targetId: params.partyId,
        detail: { fieldName: params.fieldName, lockedSource, incomingSource: params.source },
      });
      return {
        partyId: params.partyId,
        fieldName: params.fieldName,
        relation: 'conflict',
        applied: false,
        currentValue: current,
        proposedValue: proposed,
        lockedBySource: lockedSource,
        timelineId,
        notice: summary,
      };
    }

    // Allowed update
    handle.db
      .prepare(`UPDATE parties SET ${params.fieldName} = ?, updated_at = ? WHERE id = ?`)
      .run(proposed, now, params.partyId);

    handle.db
      .prepare(
        `INSERT INTO party_field_locks (party_id, field_name, value_json, source, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(party_id, field_name) DO UPDATE SET
           value_json = excluded.value_json,
           source = excluded.source,
           updated_at = excluded.updated_at`,
      )
      .run(params.partyId, params.fieldName, JSON.stringify(proposed), params.source, now);

    const timelineId = `ptl_${randomUUID().slice(0, 10)}`;
    const summary = `更新「${params.fieldName}」：来源 ${params.source}${params.reason ? `（${params.reason}）` : ''}`;
    handle.db
      .prepare(
        `INSERT INTO party_timeline (
           id, book_id, party_id, event_type, field_name, old_value, new_value,
           source, relation, summary, resolved, created_at
         ) VALUES (?, ?, ?, 'field_update', ?, ?, ?, ?, 'supersedes', ?, 1, ?)`,
      )
      .run(
        timelineId,
        handle.bookId,
        params.partyId,
        params.fieldName,
        current,
        proposed,
        params.source,
        summary,
        now,
      );

    writeAuditLog(handle, {
      eventType: 'crm_field_updated',
      actorKind: params.source === 'human' ? 'human' : 'mcp_tool',
      actorId: params.source === 'human' ? 'local_operator' : 'mcp_stdio',
      targetType: 'party',
      targetId: params.partyId,
      detail: { fieldName: params.fieldName, source: params.source },
    });

    return {
      partyId: params.partyId,
      fieldName: params.fieldName,
      relation: 'supersedes',
      applied: true,
      currentValue: proposed,
      proposedValue: proposed,
      lockedBySource: params.source,
      timelineId,
      notice: summary,
    };
  });
}

export function resolveTimelineConflict(
  handle: BookHandle,
  params: { timelineId: string; decision: 'accept_proposed' | 'keep_current' },
): void {
  withWriteTransaction(handle.db, () => {
    const t = handle.db
      .prepare(
        `SELECT id, party_id, field_name, new_value, relation, resolved FROM party_timeline WHERE id = ?`,
      )
      .get(params.timelineId) as
      | {
          id: string;
          party_id: string;
          field_name: LockablePartyField | null;
          new_value: string | null;
          relation: string;
          resolved: bigint;
        }
      | undefined;
    if (!t) throw new Error(`timeline item not found: ${params.timelineId}`);
    if (t.relation !== 'conflict') throw new Error('timeline item is not a conflict');

    handle.db.prepare(`UPDATE party_timeline SET resolved = 1 WHERE id = ?`).run(t.id);

    if (params.decision === 'accept_proposed' && t.field_name) {
      const now = new Date().toISOString();
      handle.db
        .prepare(`UPDATE parties SET ${t.field_name} = ?, updated_at = ? WHERE id = ?`)
        .run(t.new_value, now, t.party_id);
      handle.db
        .prepare(
          `INSERT INTO party_field_locks (party_id, field_name, value_json, source, updated_at)
           VALUES (?, ?, ?, 'human', ?)
           ON CONFLICT(party_id, field_name) DO UPDATE SET
             value_json = excluded.value_json,
             source = 'human',
             updated_at = excluded.updated_at`,
        )
        .run(t.party_id, t.field_name, JSON.stringify(t.new_value), now);
    }

    writeAuditLog(handle, {
      eventType: 'crm_conflict_resolved',
      actorKind: 'human',
      actorId: 'local_operator',
      targetType: 'party',
      targetId: t.party_id,
      detail: { timelineId: t.id, decision: params.decision, fieldName: t.field_name },
    });
  });
}

export function addPartyTimelineNote(
  handle: BookHandle,
  params: { partyId: string; summary: string; source?: FieldSource; eventType?: string },
): string {
  const summary = params.summary.trim();
  if (!summary) throw new Error('timeline note summary is required');
  const id = `ptl_${randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO party_timeline (
           id, book_id, party_id, event_type, source, relation, summary, resolved, created_at
         ) VALUES (?, ?, ?, ?, ?, 'note', ?, 1, ?)`,
      )
      .run(
        id,
        handle.bookId,
        params.partyId,
        params.eventType ?? 'communication',
        params.source ?? 'human',
        summary,
        now,
      );
  });
  return id;
}

export interface CustomerProfitSummary {
  partyId: string;
  partyName: string;
  contractTotalYuan: string;
  recognizedRevenueExTaxYuan: string;
  collectedCashYuan: string;
  reimbursedExpenseExTaxYuan: string;
  reimbursedExpenseIncTaxYuan: string;
  netProfitExTaxYuan: string;
  netProfitCashBasisYuan: string;
  contractCount: number;
  reimbursedBatchCount: number;
}

/**
 * Computes exact per-customer net profit directly from SQLite bigint cents:
 *   - 合同总额: non-terminated contracts for this customer
 *   - 已确认收入（不含税）: posted credit lines on revenue accounts (6001 etc.) linked to customer's contracts or party_id
 *   - 已收款: posted AR credit lines linked to customer's contracts or party_id
 *   - 归集到该客户的已报销费用票: reimbursed expense_batches linked to this party_id (or its contracts)
 *   - 真实净利（权责发生口径）= 已确认不含税收入 - 已报销费用（不含税 / 如小规模视成本则也提供含税净利参考）
 */
export function getCustomerProfitSummary(
  handle: BookHandle,
  partyId: string,
): CustomerProfitSummary {
  const party = handle.db
    .prepare(`SELECT id, name FROM parties WHERE id = ?`)
    .get(partyId) as { id: string; name: string } | undefined;
  if (!party) throw new Error(`party not found: ${partyId}`);

  const ctrRow = handle.db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(contract_amount_cents), 0) AS s
       FROM contracts WHERE party_id = ? AND status != 'terminated'`,
    )
    .get(partyId) as { cnt: bigint; s: bigint };

  const revRow = handle.db
    .prepare(
      `SELECT COALESCE(SUM(-jl.amount_cents), 0) AS s
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.code = jl.account_code
       LEFT JOIN contracts c ON c.id = je.contract_id
       WHERE je.status = 'posted'
         AND a.ar_ap_kind = 'revenue'
         AND (je.party_id = ? OR c.party_id = ?)`,
    )
    .get(partyId, partyId) as { s: bigint };

  const cashRow = handle.db
    .prepare(
      `SELECT COALESCE(SUM(ABS(jl.amount_cents)), 0) AS s
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.code = jl.account_code
       LEFT JOIN contracts c ON c.id = je.contract_id
       WHERE je.status = 'posted'
         AND a.ar_ap_kind = 'ar'
         AND jl.amount_cents < 0
         AND je.reversal_of_entry_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')
         AND (je.party_id = ? OR c.party_id = ?)`,
    )
    .get(partyId, partyId) as { s: bigint };

  const expRow = handle.db
    .prepare(
      `SELECT COUNT(*) AS cnt,
              COALESCE(SUM(eb.total_ex_tax_cents), 0) AS ex_s,
              COALESCE(SUM(eb.total_inc_tax_cents), 0) AS inc_s
       FROM expense_batches eb
       LEFT JOIN contracts c ON c.id = eb.contract_id
       LEFT JOIN journal_entries je ON je.id = eb.erp_entry_id
       WHERE eb.status = 'reimbursed'
         AND je.status = 'posted'
         AND (eb.party_id = ? OR c.party_id = ?)`,
    )
    .get(partyId, partyId) as { cnt: bigint; ex_s: bigint; inc_s: bigint };

  const netProfitExTaxCents = revRow.s - expRow.ex_s;
  const netProfitCashBasisCents = cashRow.s - expRow.inc_s;

  return {
    partyId: party.id,
    partyName: party.name,
    contractTotalYuan: formatCentsToYuan(ctrRow.s),
    recognizedRevenueExTaxYuan: formatCentsToYuan(revRow.s),
    collectedCashYuan: formatCentsToYuan(cashRow.s),
    reimbursedExpenseExTaxYuan: formatCentsToYuan(expRow.ex_s),
    reimbursedExpenseIncTaxYuan: formatCentsToYuan(expRow.inc_s),
    netProfitExTaxYuan: formatCentsToYuan(netProfitExTaxCents),
    netProfitCashBasisYuan: formatCentsToYuan(netProfitCashBasisCents),
    contractCount: Number(ctrRow.cnt),
    reimbursedBatchCount: Number(expRow.cnt),
  };
}

export interface CustomerListItem {
  id: string;
  kind: 'customer' | 'vendor' | 'both';
  name: string;
  aliases: string[];
  taxId: string | null;
  taxpayerType: string;
  stage: PartyStage;
  contactName: string | null;
  contactTitle: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  invoiceTitle: string | null;
  bankName: string | null;
  bankAccount: string | null;
  notes: string | null;
  openConflictCount: number;
  profit: CustomerProfitSummary;
  createdAt: string;
  updatedAt: string | null;
}

export function listCustomers(handle: BookHandle): CustomerListItem[] {
  const rows = handle.db
    .prepare(`SELECT * FROM parties ORDER BY COALESCE(updated_at, created_at) DESC, name ASC`)
    .all() as Array<Record<string, unknown>>;

  const aliasStmt = handle.db.prepare(
    `SELECT alias FROM party_aliases WHERE party_id = ? ORDER BY created_at`,
  );
  const conflictStmt = handle.db.prepare(
    `SELECT COUNT(*) AS cnt FROM party_timeline WHERE party_id = ? AND relation = 'conflict' AND resolved = 0`,
  );

  return rows.map((r) => {
    const id = String(r.id);
    const aliases = (aliasStmt.all(id) as Array<{ alias: string }>).map((a) => a.alias);
    const openConflictCount = Number((conflictStmt.get(id) as { cnt: bigint }).cnt);
    return {
      id,
      kind: String(r.kind) as CustomerListItem['kind'],
      name: String(r.name),
      aliases,
      taxId: (r.tax_id as string | null) ?? null,
      taxpayerType: String(r.taxpayer_type ?? 'unknown'),
      stage: String(r.stage ?? 'lead') as PartyStage,
      contactName: (r.contact_name as string | null) ?? null,
      contactTitle: (r.contact_title as string | null) ?? null,
      contactPhone: (r.contact_phone as string | null) ?? null,
      contactEmail: (r.contact_email as string | null) ?? null,
      invoiceTitle: (r.invoice_title as string | null) ?? null,
      bankName: (r.bank_name as string | null) ?? null,
      bankAccount: (r.bank_account as string | null) ?? null,
      notes: (r.notes as string | null) ?? null,
      openConflictCount,
      profit: getCustomerProfitSummary(handle, id),
      createdAt: String(r.created_at),
      updatedAt: (r.updated_at as string | null) ?? null,
    };
  });
}

export function getCustomerDetail(handle: BookHandle, partyId: string): {
  customer: CustomerListItem;
  fieldLocks: Array<{ fieldName: string; source: FieldSource; updatedAt: string }>;
  timeline: Array<{
    id: string;
    eventType: string;
    fieldName: string | null;
    oldValue: string | null;
    newValue: string | null;
    source: FieldSource;
    relation: string;
    summary: string;
    resolved: boolean;
    createdAt: string;
  }>;
} {
  const customer = listCustomers(handle).find((c) => c.id === partyId);
  if (!customer) throw new Error(`party not found: ${partyId}`);

  const fieldLocks = (
    handle.db
      .prepare(`SELECT field_name, source, updated_at FROM party_field_locks WHERE party_id = ? ORDER BY field_name`)
      .all(partyId) as Array<{ field_name: string; source: FieldSource; updated_at: string }>
  ).map((l) => ({
    fieldName: l.field_name,
    source: l.source,
    updatedAt: l.updated_at,
  }));

  const timeline = (
    handle.db
      .prepare(
        `SELECT id, event_type, field_name, old_value, new_value, source, relation, summary, resolved, created_at
         FROM party_timeline WHERE party_id = ? ORDER BY created_at DESC`,
      )
      .all(partyId) as Array<{
      id: string;
      event_type: string;
      field_name: string | null;
      old_value: string | null;
      new_value: string | null;
      source: FieldSource;
      relation: string;
      summary: string;
      resolved: bigint;
      created_at: string;
    }>
  ).map((t) => ({
    id: t.id,
    eventType: t.event_type,
    fieldName: t.field_name,
    oldValue: t.old_value,
    newValue: t.new_value,
    source: t.source,
    relation: t.relation,
    summary: t.summary,
    resolved: t.resolved === 1n,
    createdAt: t.created_at,
  }));

  return { customer, fieldLocks, timeline };
}
