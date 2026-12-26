/**
 * Append-only Human-AI Understanding Trace module (`ai_interaction_traces` + `ai_trace_changes`).
 *
 * Security & privacy invariants:
 *   - Strictly local SQLite storage; ZERO outbound network calls.
 *   - NEVER prints raw `user_prompt` or tax IDs to stderr/console or `audit_log`.
 *   - Both tables are protected by SQLite append-only triggers (no UPDATE/DELETE).
 *   - Exports formula-injection-safe UTF-8 BOM CSV & structured Markdown report.
 */

import { randomUUID } from 'node:crypto';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import { writeAuditLog } from './ledger.js';
import { escapeCsvTextCell } from './export.js';

export type TraceModuleName = 'CRM' | '合同' | '发票池' | 'ERP';
export type TraceChangeStatus = '已写入' | '待老板确认';

export interface TraceChangeInput {
  moduleName: TraceModuleName;
  targetType: string;
  targetId: string;
  actionLabel: string;
  beforeValue?: string | null;
  afterValue?: string | null;
  status: TraceChangeStatus;
}

export interface TraceChangeRecord {
  id: string;
  traceId: string;
  moduleName: TraceModuleName;
  targetType: string;
  targetId: string;
  actionLabel: string;
  beforeValue: string | null;
  afterValue: string | null;
  status: TraceChangeStatus;
  createdAt: string;
}

export interface InteractionTraceRecord {
  id: string;
  sourceAgent: string;
  userPrompt: string;
  aiUnderstanding: string;
  createdAt: string;
  moduleChanges: TraceChangeRecord[];
}

export function recordInteractionTrace(
  handle: BookHandle,
  params: {
    id?: string;
    sourceAgent?: string;
    userPrompt: string;
    aiUnderstanding: string;
    moduleChanges?: TraceChangeInput[];
  },
): InteractionTraceRecord {
  const userPrompt = params.userPrompt.trim();
  const aiUnderstanding = params.aiUnderstanding.trim();
  if (!userPrompt) throw new Error('user_prompt is required');
  if (!aiUnderstanding) throw new Error('ai_understanding is required');

  const id = params.id ?? `trc_${randomUUID().slice(0, 12)}`;
  const sourceAgent = (params.sourceAgent?.trim() || 'mcp_stdio').slice(0, 80);
  const now = new Date().toISOString();

  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO ai_interaction_traces (id, book_id, source_agent, user_prompt, ai_understanding, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, handle.bookId, sourceAgent, userPrompt, aiUnderstanding, now);

    const insChange = handle.db.prepare(
      `INSERT INTO ai_trace_changes (
         id, trace_id, book_id, module_name, target_type, target_id,
         action_label, before_value, after_value, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of params.moduleChanges ?? []) {
      insChange.run(
        `trcc_${randomUUID().slice(0, 10)}`,
        id,
        handle.bookId,
        c.moduleName,
        c.targetType,
        c.targetId,
        c.actionLabel,
        c.beforeValue ?? null,
        c.afterValue ?? null,
        c.status,
        now,
      );
    }

    // Security invariant: audit_log records ONLY metadata (NO raw user_prompt!)
    writeAuditLog(handle, {
      eventType: 'ai_trace_recorded',
      actorKind: 'mcp_tool',
      actorId: sourceAgent,
      targetType: 'ai_interaction_trace',
      targetId: id,
      detail: { changeCount: params.moduleChanges?.length ?? 0 },
    });
  });

  return getInteractionTrace(handle, id)!;
}

export function appendTraceChange(
  handle: BookHandle,
  params: {
    traceId?: string;
    sourceAgent?: string;
    userPrompt?: string;
    aiUnderstanding?: string;
    change: TraceChangeInput;
  },
): string | null {
  if (!params.traceId && (!params.userPrompt || !params.aiUnderstanding)) {
    return null;
  }
  const now = new Date().toISOString();
  if (params.traceId) {
    const existing = handle.db
      .prepare(`SELECT id FROM ai_interaction_traces WHERE id = ?`)
      .get(params.traceId) as { id: string } | undefined;
    if (!existing) {
      throw new Error(`trace_id not found: ${params.traceId}`);
    }
    withWriteTransaction(handle.db, () => {
      handle.db
        .prepare(
          `INSERT INTO ai_trace_changes (
             id, trace_id, book_id, module_name, target_type, target_id,
             action_label, before_value, after_value, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `trcc_${randomUUID().slice(0, 10)}`,
          params.traceId!,
          handle.bookId,
          params.change.moduleName,
          params.change.targetType,
          params.change.targetId,
          params.change.actionLabel,
          params.change.beforeValue ?? null,
          params.change.afterValue ?? null,
          params.change.status,
          now,
        );
    });
    return params.traceId;
  }

  const created = recordInteractionTrace(handle, {
    ...(params.sourceAgent ? { sourceAgent: params.sourceAgent } : {}),
    userPrompt: params.userPrompt!,
    aiUnderstanding: params.aiUnderstanding!,
    moduleChanges: [params.change],
  });
  return created.id;
}

export function getInteractionTrace(
  handle: BookHandle,
  traceId: string,
): InteractionTraceRecord | null {
  const row = handle.db
    .prepare(
      `SELECT id, source_agent, user_prompt, ai_understanding, created_at
       FROM ai_interaction_traces WHERE id = ?`,
    )
    .get(traceId) as
    | {
        id: string;
        source_agent: string;
        user_prompt: string;
        ai_understanding: string;
        created_at: string;
      }
    | undefined;
  if (!row) return null;

  const changes = (
    handle.db
      .prepare(
        `SELECT id, trace_id, module_name, target_type, target_id, action_label,
                before_value, after_value, status, created_at
         FROM ai_trace_changes WHERE trace_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(traceId) as Array<Record<string, unknown>>
  ).map((c) => ({
    id: String(c.id),
    traceId: String(c.trace_id),
    moduleName: String(c.module_name) as TraceModuleName,
    targetType: String(c.target_type),
    targetId: String(c.target_id),
    actionLabel: String(c.action_label),
    beforeValue: (c.before_value as string | null) ?? null,
    afterValue: (c.after_value as string | null) ?? null,
    status: String(c.status) as TraceChangeStatus,
    createdAt: String(c.created_at),
  }));

  return {
    id: row.id,
    sourceAgent: row.source_agent,
    userPrompt: row.user_prompt,
    aiUnderstanding: row.ai_understanding,
    createdAt: row.created_at,
    moduleChanges: changes,
  };
}

export function listInteractionTraces(
  handle: BookHandle,
  options?: { limit?: number },
): InteractionTraceRecord[] {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
  const rows = handle.db
    .prepare(
      `SELECT id FROM ai_interaction_traces ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(limit) as Array<{ id: string }>;
  return rows
    .map((r) => getInteractionTrace(handle, r.id))
    .filter((x): x is InteractionTraceRecord => x !== null);
}

/**
 * Exports all human-AI interaction traces as a structured Markdown report.
 */
export function buildTracesMarkdown(handle: BookHandle): string {
  const traces = listInteractionTraces(handle, { limit: 500 });
  const lines: string[] = [
    `# AI 人机理解对照轨迹报告`,
    ``,
    `- 账套编号：\`${handle.bookId}\``,
    `- 导出时间：\`${new Date().toISOString()}\``,
    `- 轨迹总数：${traces.length} 条`,
    ``,
    `> 本报告仅在本机生成与保存，零外发。用于回溯「我当初怎么跟 AI 说的 → AI 怎么理解 → 实际在哪些模块建/改了什么」。`,
    ``,
  ];

  if (traces.length === 0) {
    lines.push(`暂无 AI 理解轨迹记录。`);
    return lines.join('\n') + '\n';
  }

  for (const t of traces) {
    lines.push(`## ${t.createdAt.slice(0, 19).replace('T', ' ')} · ${t.sourceAgent}（\`${t.id}\`）`);
    lines.push(``);
    lines.push(`- **我的原话**：${t.userPrompt}`);
    lines.push(`- **AI 的理解**：${t.aiUnderstanding}`);
    lines.push(``);
    if (t.moduleChanges.length > 0) {
      lines.push(`| 模块 | 操作 | 记录 ID | 改前 | 改后 | 状态 |`);
      lines.push(`| --- | --- | --- | --- | --- | --- |`);
      for (const c of t.moduleChanges) {
        lines.push(
          `| ${c.moduleName} | ${c.actionLabel.replaceAll('|', '/')} | \`${c.targetId}\` | ${(c.beforeValue ?? '—').replaceAll('|', '/')} | ${(c.afterValue ?? '—').replaceAll('|', '/')} | ${c.status} |`,
        );
      }
      lines.push(``);
    } else {
      lines.push(`_本轮仅记录理解，未产生模块改动。_`);
      lines.push(``);
    }
  }

  return lines.join('\n') + '\n';
}

/**
 * Exports all human-AI interaction traces as formula-safe UTF-8 BOM CSV (Excel compatible).
 */
export function buildTracesCsv(handle: BookHandle): string {
  const traces = listInteractionTraces(handle, { limit: 500 });
  const header = [
    '轨迹ID',
    '时间',
    '来源助手',
    '我的原话',
    'AI的理解',
    '模块',
    '操作说明',
    '记录ID',
    '改前',
    '改后',
    '状态',
  ]
    .map(escapeCsvTextCell)
    .join(',');

  const rows: string[] = [header];
  for (const t of traces) {
    if (t.moduleChanges.length === 0) {
      rows.push(
        [
          t.id,
          t.createdAt,
          t.sourceAgent,
          t.userPrompt,
          t.aiUnderstanding,
          '',
          '',
          '',
          '',
          '',
          '',
        ]
          .map(escapeCsvTextCell)
          .join(','),
      );
    } else {
      for (const c of t.moduleChanges) {
        rows.push(
          [
            t.id,
            t.createdAt,
            t.sourceAgent,
            t.userPrompt,
            t.aiUnderstanding,
            c.moduleName,
            c.actionLabel,
            c.targetId,
            c.beforeValue ?? '',
            c.afterValue ?? '',
            c.status,
          ]
            .map(escapeCsvTextCell)
            .join(','),
        );
      }
    }
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
