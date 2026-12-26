/**
 * Contract Lifecycle & Legal (CLO) / IP Review Linkage module.
 *
 * Keeps contracts tightly coupled to CRM customers (`parties`), multi-stage milestones,
 * ledger four-number summaries, and CLO/IP risk findings — NEVER auto-edits contract text
 * and NEVER emits green "ok_to_sign" indicators.
 */

import { randomUUID } from 'node:crypto';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import { assertAmountInBounds, formatCentsToYuan } from './money.js';
import { getFourNumbersSummary, writeAuditLog } from './ledger.js';
import { generateSoftCopyrightChecklist, generateTrademarkChecklist } from './agents.js';

export interface CreateContractRichInput {
  id?: string;
  partyId: string;
  title: string;
  contractNo?: string;
  contractAmountCents: bigint;
  status?: 'draft' | 'signed' | 'delivering' | 'completed' | 'terminated';
  signedDate?: string;
  rawText?: string;
  notes?: string;
  backgroundIpDeclared?: boolean;
  milestones?: Array<{
    seqNo: number;
    title: string;
    amountCents: bigint;
    dueDate?: string;
    recognitionRule: string;
    evidenceRequired: string;
  }>;
  actorKind?: 'human' | 'mcp_tool';
  actorId?: string;
}

export function createContractWithMilestones(
  handle: BookHandle,
  input: CreateContractRichInput,
): string {
  assertAmountInBounds(input.contractAmountCents, 'contractAmountCents');
  const id = input.id ?? `ctr_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO contracts (
           id, book_id, party_id, contract_no, title, contract_amount_cents, currency, status,
           signed_date, notes, raw_text, background_ip_declared, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        handle.bookId,
        input.partyId,
        input.contractNo?.trim() || null,
        input.title.trim(),
        input.contractAmountCents,
        input.status ?? 'draft',
        input.signedDate ?? null,
        input.notes?.trim() || null,
        input.rawText ?? null,
        input.backgroundIpDeclared ? 1 : 0,
        now,
      );

    if (input.milestones?.length) {
      const insMs = handle.db.prepare(
        `INSERT INTO contract_milestones (
           id, book_id, contract_id, seq_no, title, amount_cents, currency,
           due_date, recognition_rule, evidence_required, status
         ) VALUES (?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?, 'pending')`,
      );
      for (const m of input.milestones) {
        assertAmountInBounds(m.amountCents, 'milestoneAmountCents');
        if (m.amountCents <= 0n) throw new Error('milestone amountCents must be positive');
        insMs.run(
          `ms_${randomUUID().slice(0, 12)}`,
          handle.bookId,
          id,
          m.seqNo,
          m.title.trim(),
          m.amountCents,
          m.dueDate ?? null,
          m.recognitionRule,
          m.evidenceRequired,
        );
      }
    }

    writeAuditLog(handle, {
      eventType: 'contract_created',
      actorKind: input.actorKind ?? 'human',
      actorId: input.actorId ?? 'local_operator',
      targetType: 'contract',
      targetId: id,
      detail: { status: input.status ?? 'draft', milestoneCount: input.milestones?.length ?? 0 },
    });
  });

  return id;
}

export function updateContractMeta(
  handle: BookHandle,
  params: {
    contractId: string;
    status?: 'draft' | 'signed' | 'delivering' | 'completed' | 'terminated';
    rawText?: string;
    notes?: string;
    signedDate?: string;
    contractNo?: string;
    backgroundIpDeclared?: boolean;
  },
): void {
  withWriteTransaction(handle.db, () => {
    const existing = handle.db
      .prepare(`SELECT id FROM contracts WHERE id = ?`)
      .get(params.contractId) as { id: string } | undefined;
    if (!existing) throw new Error(`contract not found: ${params.contractId}`);

    if (params.status !== undefined) {
      handle.db.prepare(`UPDATE contracts SET status = ? WHERE id = ?`).run(params.status, params.contractId);
    }
    if (params.rawText !== undefined) {
      handle.db.prepare(`UPDATE contracts SET raw_text = ? WHERE id = ?`).run(params.rawText, params.contractId);
    }
    if (params.notes !== undefined) {
      handle.db.prepare(`UPDATE contracts SET notes = ? WHERE id = ?`).run(params.notes, params.contractId);
    }
    if (params.signedDate !== undefined) {
      handle.db.prepare(`UPDATE contracts SET signed_date = ? WHERE id = ?`).run(params.signedDate, params.contractId);
    }
    if (params.contractNo !== undefined) {
      handle.db.prepare(`UPDATE contracts SET contract_no = ? WHERE id = ?`).run(params.contractNo, params.contractId);
    }
    if (params.backgroundIpDeclared !== undefined) {
      handle.db
        .prepare(`UPDATE contracts SET background_ip_declared = ? WHERE id = ?`)
        .run(params.backgroundIpDeclared ? 1 : 0, params.contractId);
    }
  });
}

export interface ContractListItem {
  id: string;
  contractNo: string | null;
  partyId: string;
  partyName: string;
  title: string;
  contractAmountYuan: string;
  status: string;
  signedDate: string | null;
  legalReviewStatus: string;
  ipReviewStatus: string;
  backgroundIpDeclared: boolean;
  milestoneCount: number;
  fulfilledCount: number;
  highRiskCount: number;
  mediumRiskCount: number;
  collectedCashYuan: string;
  outstandingReceivableYuan: string;
  invoicedTotalYuan: string;
  createdAt: string;
}

export function listContracts(handle: BookHandle): ContractListItem[] {
  const rows = handle.db
    .prepare(
      `SELECT c.*, p.name AS party_name
       FROM contracts c
       JOIN parties p ON p.id = c.party_id
       ORDER BY c.created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;

  const msCountStmt = handle.db.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'fulfilled' THEN 1 ELSE 0 END), 0) AS fulfilled
     FROM contract_milestones WHERE contract_id = ?`,
  );
  const fndCountStmt = handle.db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END), 0) AS high_cnt,
            COALESCE(SUM(CASE WHEN severity = 'medium' THEN 1 ELSE 0 END), 0) AS med_cnt
     FROM review_findings WHERE contract_id = ?`,
  );

  return rows.map((r) => {
    const id = String(r.id);
    const ms = msCountStmt.get(id) as { total: bigint; fulfilled: bigint };
    const fnd = fndCountStmt.get(id) as { high_cnt: bigint; med_cnt: bigint };
    const four = getFourNumbersSummary(handle, { contractId: id });
    return {
      id,
      contractNo: (r.contract_no as string | null) ?? null,
      partyId: String(r.party_id),
      partyName: String(r.party_name),
      title: String(r.title),
      contractAmountYuan: formatCentsToYuan(r.contract_amount_cents as bigint),
      status: String(r.status),
      signedDate: (r.signed_date as string | null) ?? null,
      legalReviewStatus: String(r.legal_review_status ?? 'not_reviewed'),
      ipReviewStatus: String(r.ip_review_status ?? 'not_reviewed'),
      backgroundIpDeclared: (r.background_ip_declared as bigint) === 1n,
      milestoneCount: Number(ms.total),
      fulfilledCount: Number(ms.fulfilled),
      highRiskCount: Number(fnd.high_cnt),
      mediumRiskCount: Number(fnd.med_cnt),
      collectedCashYuan: four.collectedCashYuan,
      outstandingReceivableYuan: four.outstandingReceivableYuan,
      invoicedTotalYuan: four.invoicedTotalYuan,
      createdAt: String(r.created_at),
    };
  });
}

export function getContractDetail(handle: BookHandle, contractId: string) {
  const summary = listContracts(handle).find((c) => c.id === contractId);
  if (!summary) throw new Error(`contract not found: ${contractId}`);

  const raw = handle.db
    .prepare(`SELECT raw_text, notes FROM contracts WHERE id = ?`)
    .get(contractId) as { raw_text: string | null; notes: string | null };

  const milestones = (
    handle.db
      .prepare(
        `SELECT id, seq_no, title, amount_cents, due_date, recognition_rule,
                evidence_required, status, fulfilled_at, tax_obligation_date, evidence_ref
         FROM contract_milestones WHERE contract_id = ? ORDER BY seq_no`,
      )
      .all(contractId) as Array<Record<string, unknown>>
  ).map((m) => ({
    id: String(m.id),
    seqNo: Number(m.seq_no),
    title: String(m.title),
    amountYuan: formatCentsToYuan(m.amount_cents as bigint),
    dueDate: (m.due_date as string | null) ?? null,
    recognitionRule: String(m.recognition_rule),
    evidenceRequired: String(m.evidence_required),
    status: String(m.status),
    fulfilledAt: (m.fulfilled_at as string | null) ?? null,
    taxObligationDate: (m.tax_obligation_date as string | null) ?? null,
    evidenceRef: (m.evidence_ref as string | null) ?? null,
  }));

  const findings = (
    handle.db
      .prepare(
        `SELECT id, agent_domain, category, severity, start_offset, end_offset,
                excerpt, note, suggestion_gentle, suggestion_firm, disclaimer, created_at
         FROM review_findings WHERE contract_id = ? ORDER BY agent_domain, start_offset`,
      )
      .all(contractId) as Array<Record<string, unknown>>
  ).map((f) => ({
    id: String(f.id),
    agentDomain: String(f.agent_domain) as 'legal' | 'ip',
    category: String(f.category),
    severity: String(f.severity),
    startOffset: Number(f.start_offset),
    endOffset: Number(f.end_offset),
    excerpt: String(f.excerpt),
    note: String(f.note),
    suggestionGentle: (f.suggestion_gentle as string | null) ?? null,
    suggestionFirm: (f.suggestion_firm as string | null) ?? null,
    disclaimer: String(f.disclaimer),
    createdAt: String(f.created_at),
  }));

  const fourNumbers = getFourNumbersSummary(handle, { contractId });

  return {
    contract: summary,
    rawText: raw.raw_text ?? '',
    notes: raw.notes ?? '',
    milestones,
    findings,
    fourNumbers,
    notCoveredItems: [
      '未覆盖：合同主体真实资质、签章授权链、境外法律适用、行业特许监管及隐含关联交易风险。',
      '未覆盖：未命中规则不代表条款安全或“可签”；请结合业务实质做人工终审。',
    ],
    ipChecklists: {
      softCopyright: generateSoftCopyrightChecklist(),
      trademark: generateTrademarkChecklist(summary.title),
    },
  };
}
