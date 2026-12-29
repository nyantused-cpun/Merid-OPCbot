/**
 * Local 4-live-table HTTP server for Merid-OPCbot.
 *
 * Security invariants:
 *   - Binds strictly to `127.0.0.1` (never exposes 0.0.0.0 or public interfaces).
 *   - Strict `Host` header allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`) to block DNS rebinding.
 *   - Strict `Origin` header validation on all state-changing requests.
 *   - Per-session random CSRF token required via `X-OPC-CSRF` header on every mutating request.
 *   - Strict CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
 *   - SSE (`/api/events`) polls SQLite `PRAGMA data_version` every 400ms so external MCP process
 *     writes appear in the browser automatically within <0.5s!
 *   - Human-only actions (`/api/human/*`) mint a trusted `HumanConfirmationToken` with
 *     `authContext: 'local_web_human_confirm'`; MCP NEVER has access to these endpoints.
 */

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { openBook, type BookHandle } from './db.js';
import {
  allocateSettlementHuman,
  closePeriodHuman,
  ensureQuarterPeriodForDate,
  getFourNumbersSummary,
  getJournalEntryDetail,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  markMilestoneFulfilled,
  postDraftEntryHuman,
  reversePostedEntryHuman,
  seedDefaultAccounts,
  upsertCompanyProfile,
  voidDraftEntryHuman,
} from './ledger.js';
import {
  createCustomer,
  getCustomerDetail,
  listCustomers,
  type LockablePartyField,
  type PartyStage,
  resolveTimelineConflict,
  updateCustomerField,
} from './crm.js';
import {
  createContractWithMilestones,
  getContractDetail,
  listContracts,
  updateContractMeta,
} from './contracts.js';
import {
  createExpenseBatchDraft,
  ingestXmlUpload,
  listExpenseBatches,
  listInvoices,
  recordManualPaperExpenseInvoice,
  reimburseAndPostExpenseBatchHuman,
  removeExceptionDocumentHuman,
  voidExpenseBatchHuman,
} from './expense.js';
import {
  clearVerifierCredentials,
  getMaskedVerifierSettings,
  listVerificationReceipts,
  recordManualOfficialVerificationHuman,
  resetVerifierToOfflineDefault,
  saveVerifierSettings,
  verifyInvoiceOnlineHuman,
} from './invoice-verifier.js';
import {
  getWhitelistedInboxDir,
  scanLocalMailFolder,
  scanWhitelistedInboxDir,
  setWhitelistedInboxDir,
} from './mail-intake.js';
import { generateMonthlyArchive, listArchiveBundles } from './archive.js';
import { buildTracesCsv, buildTracesMarkdown, listInteractionTraces } from './traces.js';
import { ipCheckContractBackgroundIp, legalReviewContract } from './agents.js';
import { buildExcelCompatibleCsv, buildMarkdownSummary } from './export.js';
import { parseYuanToCents } from './money.js';
import { renderUiHtml } from './ui-html.js';

export interface UiServerOptions {
  dataDir: string;
  port?: number;
  host?: '127.0.0.1';
  openBrowser?: boolean;
}

export interface UiServerHandle {
  url: string;
  port: number;
  host: '127.0.0.1';
  csrfToken: string;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase();
  return (
    h === `127.0.0.1:${port}` ||
    h === `localhost:${port}` ||
    h === `[::1]:${port}`
  );
}

function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true; // Non-browser curl/tests still require X-OPC-CSRF
  const o = originHeader.trim().toLowerCase();
  return (
    o === `http://127.0.0.1:${port}` ||
    o === `http://localhost:${port}` ||
    o === `http://[::1]:${port}`
  );
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('JSON body must be an object'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(JSON.stringify(payload));
}

function buildBossTodoPayload(handle: BookHandle, summary: ReturnType<typeof getFourNumbersSummary>) {
  const drafts = ledgerCoverageCheck(handle).draftEntriesPendingApproval;
  const enrichedDrafts = drafts.map((d) => {
    const meta = handle.db
      .prepare(
        `SELECT je.source_type, je.source_id, je.source_event, je.entry_date,
                p.name AS party_name, c.title AS contract_title,
                COALESCE(SUM(CASE WHEN jl.amount_cents > 0 THEN jl.amount_cents ELSE 0 END), 0) AS total_debit_cents
         FROM journal_entries je
         LEFT JOIN parties p ON p.id = je.party_id
         LEFT JOIN contracts c ON c.id = je.contract_id
         LEFT JOIN journal_lines jl ON jl.entry_id = je.id
         WHERE je.id = ?
         GROUP BY je.id`,
      )
      .get(d.entryId) as
      | {
          source_type: string;
          source_id: string;
          source_event: string;
          entry_date: string;
          party_name: string | null;
          contract_title: string | null;
          total_debit_cents: bigint;
        }
      | undefined;

    const totalYuan = meta ? (Number(meta.total_debit_cents) / 100).toFixed(2) : '0.00';
    const partyLabel = meta?.party_name ?? '往来单位';
    const contractLabel = meta?.contract_title ?? '对应合同';
    const st = meta?.source_type ?? 'manual';

    let headline = `确认记入账本：${d.description}`;
    let impactPreview = `点完后：这笔 ¥${Number(totalYuan).toLocaleString('zh-CN', { minimumFractionDigits: 2 })} 将正式记入账本`;
    let actionLabel = '确认记账';
    let billKind: 'income' | 'receipt' | 'expense' | 'general' = 'general';

    if (st === 'bank_receipt') {
      billKind = 'receipt';
      const curCash = Number(summary.collectedCashYuan);
      const curAr = Number(summary.outstandingReceivableYuan);
      const amt = Number(totalYuan);
      const nextCash = curCash + amt;
      const nextAr = Math.max(0, curAr - amt);
      headline = `确认记入账本：收到 ${partyLabel} ¥${amt.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`;
      impactPreview = `点完后：已收款变 ¥${nextCash.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}；接着点一下「确认抵扣」把待收款减至 ¥${nextAr.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`;
      actionLabel = '确认记账';
    } else if (st === 'expense_batch') {
      billKind = 'expense';
      const amt = Number(totalYuan);
      headline = `确认公司支出：${meta?.party_name ? `${meta.party_name} 相关成本` : '公司公共费用'} ¥${amt.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`;
      impactPreview = meta?.party_name
        ? `点完后：公司已记支出增加 ¥${amt.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}，「${meta.party_name}」净利自动更新`
        : `点完后：公司已记支出增加 ¥${amt.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}（未关联客户）`;
      actionLabel = '确认记账';
    } else if (st === 'contract_milestone' || st === 'contract') {
      billKind = 'income';
      const amt = Number(totalYuan);
      const curAr = Number(summary.outstandingReceivableYuan);
      const nextAr = curAr + amt;
      headline = `确认已履约待收：${contractLabel}（${partyLabel}）¥${amt.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`;
      impactPreview = `点完后：待收款增至 ¥${nextAr.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}，不影响银行卡余额`;
      actionLabel = '确认记账';
    }

    return {
      ...d,
      entryDate: meta?.entry_date ?? '',
      sourceType: st,
      partyName: meta?.party_name ?? null,
      contractTitle: meta?.contract_title ?? null,
      totalYuan,
      billKind,
      headline,
      impactPreview,
      actionLabel,
    };
  });

  // Find posted unallocated cash receipt lines paired with open AR item lines of the same party
  const cashLines = handle.db
    .prepare(
      `SELECT jl.id AS cash_line_id, je.party_id, p.name AS party_name,
              je.contract_id, c.title AS contract_title,
              ABS(jl.amount_cents) AS amt_cents, je.entry_date
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.code = jl.account_code
       JOIN parties p ON p.id = je.party_id
       LEFT JOIN contracts c ON c.id = je.contract_id
       WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents < 0
         AND je.reversal_of_entry_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')`,
    )
    .all() as Array<{
    cash_line_id: string;
    party_id: string;
    party_name: string;
    contract_id: string | null;
    contract_title: string | null;
    amt_cents: bigint;
    entry_date: string;
  }>;

  const pendingAllocations: Array<{
    partyId: string;
    partyName: string;
    contractTitle: string;
    milestoneTitle: string;
    itemLineId: string;
    cashLineId: string;
    suggestedYuan: string;
    receiptDate: string;
    headline: string;
    impactPreview: string;
  }> = [];

  for (const cl of cashLines) {
    const used = (
      handle.db
        .prepare(`SELECT COALESCE(SUM(allocated_cents), 0) AS s FROM settlement_allocations WHERE cash_line_id = ?`)
        .get(cl.cash_line_id) as { s: bigint }
    ).s;
    const cashRem = cl.amt_cents - used;
    if (cashRem <= 0n) continue;

    const item = handle.db
      .prepare(
        `SELECT jl.id AS item_line_id, jl.amount_cents,
                COALESCE(m.title, c.title, '应收账款') AS ms_title,
                COALESCE(c.title, '对应合同') AS ctr_title
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.code = jl.account_code
         LEFT JOIN contract_milestones m ON m.id = je.milestone_id
         LEFT JOIN contracts c ON c.id = je.contract_id
         WHERE je.status = 'posted' AND a.ar_ap_kind = 'ar' AND jl.amount_cents > 0
           AND je.party_id = ?
           AND je.reversal_of_entry_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_entry_id = je.id AND r.status = 'posted')
         ORDER BY je.entry_date ASC`,
      )
      .all(cl.party_id) as Array<{
      item_line_id: string;
      amount_cents: bigint;
      ms_title: string;
      ctr_title: string;
    }>;

    for (const it of item) {
      const itUsed = (
        handle.db
          .prepare(`SELECT COALESCE(SUM(allocated_cents), 0) AS s FROM settlement_allocations WHERE item_line_id = ?`)
          .get(it.item_line_id) as { s: bigint }
      ).s;
      const itRem = it.amount_cents - itUsed;
      if (itRem <= 0n) continue;
      const suggest = cashRem < itRem ? cashRem : itRem;
      const sugYuan = (Number(suggest) / 100).toFixed(2);
      const nextAr = Math.max(0, Number(summary.outstandingReceivableYuan) - Number(sugYuan));
      pendingAllocations.push({
        partyId: cl.party_id,
        partyName: cl.party_name,
        contractTitle: it.ctr_title,
        milestoneTitle: it.ms_title,
        itemLineId: it.item_line_id,
        cashLineId: cl.cash_line_id,
        suggestedYuan: sugYuan,
        receiptDate: cl.entry_date,
        headline: `把刚收到的 ¥${Number(sugYuan).toLocaleString('zh-CN', { minimumFractionDigits: 2 })} 抵扣到「${it.ctr_title}」${it.ms_title}`,
        impactPreview: `点完后：这笔回款已归属，待收款从 ¥${Number(summary.outstandingReceivableYuan).toLocaleString('zh-CN', { minimumFractionDigits: 2 })} 减至 ¥${nextAr.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`,
      });
      break;
    }
  }

  return { enrichedDrafts, pendingAllocations };
}

function buildBootstrapPayload(handle: BookHandle) {
  const profile = handle.db
    .prepare(`SELECT legal_name, tax_id, taxpayer_type, filing_cycle, region FROM company_profile WHERE book_id = ?`)
    .get(handle.bookId) as Record<string, unknown> | undefined;

  const postedRows = handle.db
    .prepare(`SELECT id, reversal_of_entry_id FROM journal_entries WHERE status = 'posted' ORDER BY entry_date DESC, created_at DESC LIMIT 200`)
    .all() as Array<{ id: string; reversal_of_entry_id: string | null }>;

  const reversedOriginalIds = new Set<string>();
  for (const r of postedRows) {
    if (r.reversal_of_entry_id) reversedOriginalIds.add(r.reversal_of_entry_id);
  }

  const postedEntries = postedRows.map((r) => {
    const detail = getJournalEntryDetail(handle, r.id);
    const postedMeta = handle.db
      .prepare(`SELECT posted_by, posted_at, source_type FROM journal_entries WHERE id = ?`)
      .get(r.id) as { posted_by: string | null; posted_at: string | null; source_type: string };
    const cleanDesc = detail.description.replace(/（待老板确认）/g, '').trim();
    const displayTitle = cleanDesc
      .replace(/\[[a-z0-9_]+\]\s*/gi, '')
      .replace(/[（(]\s*(?:exp|doc|je|ms|ctr|pty|arc)_[a-z0-9_-]+\s*[)）]/gi, '')
      .replace(/\s+je_[a-z0-9_-]+/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    let debitSumCents = 0;
    for (const l of detail.lines) {
      if (l.direction === '借') debitSumCents += Math.round(Number(l.amountYuan) * 100);
    }
    const isReversal = Boolean(r.reversal_of_entry_id);
    const isWithdrawn = isReversal || reversedOriginalIds.has(r.id);
    const isExpense = postedMeta.source_type === 'expense_batch';
    const isReceipt = postedMeta.source_type === 'bank_receipt';
    return {
      ...detail,
      description: cleanDesc,
      displayTitle: displayTitle || cleanDesc,
      totalYuan: (debitSumCents / 100).toFixed(2),
      amountTone: isWithdrawn ? 'muted' : (isReceipt ? 'in' : (isExpense ? 'out' : 'neutral')),
      sourceType: postedMeta.source_type,
      reversalOfEntryId: r.reversal_of_entry_id,
      withdrawn: isWithdrawn,
      postedBy: postedMeta.posted_by,
      postedAt: postedMeta.posted_at,
    };
  });

  const openPeriods = handle.db
    .prepare(`SELECT period, start_date, end_date FROM accounting_periods WHERE closed = 0 ORDER BY start_date DESC`)
    .all() as Array<{ period: string; start_date: string; end_date: string }>;

  const summary = getFourNumbersSummary(handle);
  const coverage = ledgerCoverageCheck(handle);
  const bossTodo = buildBossTodoPayload(handle, summary);
  const traces = listInteractionTraces(handle, { limit: 100 });
  const traceByTargetId: Record<string, { traceId: string; userPrompt: string; aiUnderstanding: string; sourceAgent: string; createdAt: string }> = {};
  for (const t of traces) {
    for (const c of t.moduleChanges) {
      if (!traceByTargetId[c.targetId]) {
        traceByTargetId[c.targetId] = {
          traceId: t.id,
          userPrompt: t.userPrompt,
          aiUnderstanding: t.aiUnderstanding,
          sourceAgent: t.sourceAgent,
          createdAt: t.createdAt,
        };
      }
    }
  }

  return {
    bookId: handle.bookId,
    profile: profile ?? null,
    inboxDir: getWhitelistedInboxDir(handle),
    customers: listCustomers(handle),
    contracts: listContracts(handle),
    invoices: listInvoices(handle),
    expenseBatches: listExpenseBatches(handle),
    summary,
    coverage,
    enrichedDrafts: bossTodo.enrichedDrafts,
    pendingAllocations: bossTodo.pendingAllocations,
    postedEntries,
    openPeriods,
    archives: listArchiveBundles(handle).map((a) => ({
      ...a,
      relativeDir: `archives/${path.basename(a.bundleDir)}`,
      bundleDir: path.basename(a.bundleDir), // Never leak host drive letters/usernames to browser UI!
    })),
    verifierSettings: getMaskedVerifierSettings(handle.dataDir),
    traces,
    traceByTargetId,
  };
}

function openSystemBrowser(url: string): void {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

export async function startUiServer(options: UiServerOptions): Promise<UiServerHandle> {
  const host: '127.0.0.1' = '127.0.0.1';
  const requestedPort = options.port ?? 3721;
  const csrfToken = randomBytes(24).toString('base64url');
  const handle = openBook(options.dataDir);
  seedDefaultAccounts(handle);
  // Ensure today's quarterly accounting period exists so fresh books never hit FK dead-ends!
  ensureQuarterPeriodForDate(handle, new Date().toISOString().slice(0, 10));

  const sseClients = new Set<http.ServerResponse>();
  let lastDataVersion = 0n;
  try {
    const dv = handle.db.prepare(`PRAGMA data_version;`).get() as { data_version: bigint };
    lastDataVersion = dv.data_version;
  } catch {
    // ignore
  }

  const broadcastUpdate = (reason: string) => {
    const payload = `event: update\ndata: ${JSON.stringify({ reason, at: Date.now() })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  // Detect external MCP / CLI writes to SQLite within ~400ms
  const watcher = setInterval(() => {
    if (sseClients.size === 0) return;
    try {
      const dv = handle.db.prepare(`PRAGMA data_version;`).get() as { data_version: bigint };
      if (dv.data_version !== lastDataVersion) {
        lastDataVersion = dv.data_version;
        broadcastUpdate('external_sqlite_change');
      }
    } catch {
      // ignore closed db
    }
  }, 400);
  watcher.unref();

  let actualPort = requestedPort;
  const html = renderUiHtml(csrfToken);

  const server = http.createServer(async (req, res) => {
    try {
      // 1. Strict Host header check (blocks DNS rebinding)
      if (!isAllowedHost(req.headers.host, actualPort)) {
        sendJson(res, 403, { error: 'Forbidden Host header (127.0.0.1 local access only)' });
        return;
      }

      const method = req.method ?? 'GET';
      const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort}`);
      const pathname = parsedUrl.pathname;

      // 2. Origin, Sec-Fetch-Site & CSRF checks for all state-mutating requests
      if (method !== 'GET' && method !== 'HEAD') {
        if (String(req.headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') {
          sendJson(res, 403, { error: 'Forbidden cross-site request' });
          return;
        }
        if (!isAllowedOrigin(req.headers.origin, actualPort)) {
          sendJson(res, 403, { error: 'Forbidden Origin header' });
          return;
        }
        const provided = String(req.headers['x-opc-csrf'] ?? '');
        if (!provided || provided !== csrfToken) {
          sendJson(res, 403, { error: 'Invalid or missing X-OPC-CSRF token' });
          return;
        }
      }

      if (method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      // === HTML Root ===
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(html);
        return;
      }

      // === SSE ===
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(`: connected\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // === Bootstrap & Exports ===
      if (method === 'GET' && pathname === '/api/bootstrap') {
        sendJson(res, 200, buildBootstrapPayload(handle));
        return;
      }
      if (method === 'GET' && pathname === '/api/export/csv') {
        const kindRaw = parsedUrl.searchParams.get('kind') ?? 'summary';
        const kind =
          kindRaw === 'customers' || kindRaw === 'contracts' || kindRaw === 'invoices'
            ? kindRaw
            : 'summary';
        const csv = buildExcelCompatibleCsv(handle, kind);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${kind}.csv"`,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(csv);
        return;
      }
      if (method === 'GET' && pathname === '/api/export/markdown') {
        const md = buildMarkdownSummary(handle);
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="opc_full_summary.md"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(md);
        return;
      }
      if (method === 'GET' && pathname === '/api/traces') {
        sendJson(res, 200, { traces: listInteractionTraces(handle, { limit: 200 }) });
        return;
      }
      if (method === 'GET' && pathname === '/api/export/traces/markdown') {
        const md = buildTracesMarkdown(handle);
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ai_understanding_traces.md"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(md);
        return;
      }
      if (method === 'GET' && pathname === '/api/export/traces/csv') {
        const csv = buildTracesCsv(handle);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ai_understanding_traces.csv"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(csv);
        return;
      }

      // === CRM ===
      if (method === 'POST' && pathname === '/api/customers') {
        const b = await readJsonBody(req);
        const aliases = Array.isArray(b.aliases) ? b.aliases.map(String) : undefined;
        const id = createCustomer(handle, {
          name: String(b.name ?? ''),
          ...(aliases ? { aliases } : {}),
          taxId: b.taxId ? String(b.taxId) : null,
          contactName: b.contactName ? String(b.contactName) : null,
          stage: (b.stage as PartyStage) ?? 'lead',
          source: 'human',
        });
        broadcastUpdate('crm_created');
        sendJson(res, 201, { ok: true, partyId: id });
        return;
      }
      const custMatch = /^\/api\/customers\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && custMatch) {
        sendJson(res, 200, getCustomerDetail(handle, decodeURIComponent(custMatch[1]!)));
        return;
      }
      const custFieldMatch = /^\/api\/customers\/([^/]+)\/field$/.exec(pathname);
      if (method === 'POST' && custFieldMatch) {
        const b = await readJsonBody(req);
        const out = updateCustomerField(handle, {
          partyId: decodeURIComponent(custFieldMatch[1]!),
          fieldName: String(b.fieldName ?? '') as LockablePartyField,
          value: b.value === null ? null : String(b.value ?? ''),
          source: 'human',
        });
        broadcastUpdate('crm_updated');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/customers/conflicts/resolve') {
        const b = await readJsonBody(req);
        const dec = b.decision === 'accept_proposed' ? 'accept_proposed' : 'keep_current';
        resolveTimelineConflict(handle, {
          timelineId: String(b.timelineId ?? ''),
          decision: dec,
        });
        broadcastUpdate('crm_conflict_resolved');
        sendJson(res, 200, { ok: true });
        return;
      }

      // === Company Profile & Accounting Periods ===
      if (method === 'POST' && pathname === '/api/company-profile') {
        const b = await readJsonBody(req);
        const legalName = String(b.legalName ?? '').trim();
        if (!legalName) throw new Error('请填写本公司全称（开票抬头）');
        upsertCompanyProfile(handle, {
          legalName,
          ...(b.taxId ? { taxId: String(b.taxId).trim() } : {}),
          taxpayerType: b.taxpayerType === 'general' ? 'general' : 'small_scale',
          filingCycle: b.filingCycle === 'monthly' ? 'monthly' : 'quarterly',
        });
        broadcastUpdate('profile_updated');
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === 'POST' && pathname === '/api/periods/ensure') {
        const b = await readJsonBody(req);
        const out = ensureQuarterPeriodForDate(
          handle,
          String(b.date ?? new Date().toISOString().slice(0, 10)),
        );
        broadcastUpdate('period_ensured');
        sendJson(res, 200, { ok: true, ...out });
        return;
      }
      if (method === 'POST' && pathname === '/api/inbox-dir') {
        const b = await readJsonBody(req);
        const real = setWhitelistedInboxDir(handle, String(b.inboxDir ?? ''));
        broadcastUpdate('inbox_dir_updated');
        sendJson(res, 200, { ok: true, inboxDir: real });
        return;
      }

      // === Archive Downloads ===
      const arcFileMatch = /^\/api\/archives\/([^/]+)\/(report|manifest)$/.exec(pathname);
      if (method === 'GET' && arcFileMatch) {
        const arcId = decodeURIComponent(arcFileMatch[1]!);
        const kind = arcFileMatch[2]!;
        const row = handle.db
          .prepare(`SELECT bundle_dir FROM archive_bundles WHERE id = ?`)
          .get(arcId) as { bundle_dir: string } | undefined;
        if (!row) {
          sendJson(res, 404, { error: 'archive bundle not found' });
          return;
        }
        const filename = kind === 'report' ? 'four_properties_report.md' : 'archive_manifest.json';
        const full = path.join(row.bundle_dir, filename);
        if (!existsSync(full)) {
          sendJson(res, 404, { error: 'archive file missing on disk' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': kind === 'report' ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${arcId}_${filename}"`,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(readFileSync(full));
        return;
      }

      // === Contracts / CLO / IP ===
      if (method === 'POST' && pathname === '/api/contracts') {
        const b = await readJsonBody(req);
        const rawMs = Array.isArray(b.milestones) ? b.milestones : [];
        const milestones = rawMs
          .filter((m) => m && typeof m === 'object')
          .map((m, idx) => {
            const o = m as Record<string, unknown>;
            return {
              seqNo: idx + 1,
              title: String(o.title ?? `第 ${idx + 1} 期`),
              amountCents: parseYuanToCents(String(o.amountYuan ?? '0')),
              recognitionRule: String(o.recognitionRule ?? '双方确认交付验收后记收入'),
              evidenceRequired: String(o.evidenceRequired ?? '验收确认记录'),
            };
          });
        const id = createContractWithMilestones(handle, {
          partyId: String(b.partyId ?? ''),
          title: String(b.title ?? ''),
          contractAmountCents: parseYuanToCents(String(b.contractAmountYuan ?? '0')),
          status: b.status === 'signed' ? 'signed' : 'draft',
          rawText: String(b.rawText ?? ''),
          ...(milestones.length ? { milestones } : {}),
        });
        broadcastUpdate('contract_created');
        sendJson(res, 201, { ok: true, contractId: id });
        return;
      }
      const ctrStatusMatch = /^\/api\/contracts\/([^/]+)\/status$/.exec(pathname);
      if (method === 'POST' && ctrStatusMatch) {
        const b = await readJsonBody(req);
        const allowed = ['draft', 'signed', 'delivering', 'completed', 'terminated'] as const;
        const st = String(b.status ?? 'draft');
        if (!allowed.includes(st as (typeof allowed)[number])) {
          throw new Error(`invalid contract status: ${st}`);
        }
        updateContractMeta(handle, {
          contractId: decodeURIComponent(ctrStatusMatch[1]!),
          status: st as (typeof allowed)[number],
          ...(b.notes !== undefined ? { notes: String(b.notes) } : {}),
        });
        broadcastUpdate('contract_updated');
        sendJson(res, 200, { ok: true });
        return;
      }
      const ctrMatch = /^\/api\/contracts\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && ctrMatch) {
        sendJson(res, 200, getContractDetail(handle, decodeURIComponent(ctrMatch[1]!)));
        return;
      }
      const ctrLegalMatch = /^\/api\/contracts\/([^/]+)\/legal-review$/.exec(pathname);
      if (method === 'POST' && ctrLegalMatch) {
        const cid = decodeURIComponent(ctrLegalMatch[1]!);
        const row = handle.db.prepare(`SELECT raw_text FROM contracts WHERE id = ?`).get(cid) as
          | { raw_text: string | null }
          | undefined;
        if (!row) {
          sendJson(res, 404, { error: 'contract not found' });
          return;
        }
        const out = legalReviewContract(handle, { contractId: cid, contractText: row.raw_text ?? '' });
        broadcastUpdate('legal_reviewed');
        sendJson(res, 200, out);
        return;
      }
      const ctrIpMatch = /^\/api\/contracts\/([^/]+)\/ip-review$/.exec(pathname);
      if (method === 'POST' && ctrIpMatch) {
        const cid = decodeURIComponent(ctrIpMatch[1]!);
        const row = handle.db.prepare(`SELECT raw_text FROM contracts WHERE id = ?`).get(cid) as
          | { raw_text: string | null }
          | undefined;
        if (!row) {
          sendJson(res, 404, { error: 'contract not found' });
          return;
        }
        const out = ipCheckContractBackgroundIp(handle, { contractId: cid, contractText: row.raw_text ?? '' });
        broadcastUpdate('ip_reviewed');
        sendJson(res, 200, out);
        return;
      }
      const msMatch = /^\/api\/milestones\/([^/]+)\/fulfill$/.exec(pathname);
      if (method === 'POST' && msMatch) {
        const b = await readJsonBody(req);
        markMilestoneFulfilled(handle, {
          milestoneId: decodeURIComponent(msMatch[1]!),
          fulfilledAt: String(b.fulfilledAt ?? new Date().toISOString().slice(0, 10)),
          taxObligationDate: String(b.taxObligationDate ?? new Date().toISOString().slice(0, 10)),
          evidenceRef: String(b.evidenceRef ?? 'LOCAL-WEB-CONFIRM'),
        });
        broadcastUpdate('milestone_fulfilled');
        sendJson(res, 200, { ok: true });
        return;
      }

      // === Invoices & Expense Batches ===
      if (method === 'POST' && pathname === '/api/invoices/upload-xml') {
        const b = await readJsonBody(req);
        const filename = String(b.filename ?? 'upload.xml');
        // Prefer byte-exact base64 upload so UTF-8 BOM & original SHA-256 stay 100% intact!
        const xmlBuffer =
          typeof b.xmlBase64 === 'string' && b.xmlBase64.length > 0
            ? Buffer.from(b.xmlBase64, 'base64')
            : Buffer.from(String(b.xmlText ?? ''), 'utf8');
        const out = ingestXmlUpload(handle, {
          originalFilename: filename,
          xmlBuffer,
          sourceChannel: 'manual_upload',
        });
        broadcastUpdate('invoice_uploaded');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/invoices/scan-mail') {
        const configured = getWhitelistedInboxDir(handle);
        const out = configured ? scanWhitelistedInboxDir(handle) : scanLocalMailFolder(handle);
        broadcastUpdate('mail_scanned');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/invoices/paper') {
        const b = await readJsonBody(req);
        const out = recordManualPaperExpenseInvoice(handle, {
          invoiceNo: String(b.invoiceNo ?? ''),
          issueDate: String(b.issueDate ?? new Date().toISOString().slice(0, 10)),
          sellerName: String(b.sellerName ?? ''),
          buyerName: String(b.buyerName ?? ''),
          amountExTaxCents: parseYuanToCents(String(b.amountExTaxYuan ?? '0')),
          taxCents: parseYuanToCents(String(b.taxYuan ?? '0')),
        });
        broadcastUpdate('paper_invoice_added');
        sendJson(res, 201, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/expense-batches') {
        const b = await readJsonBody(req);
        const docIds = Array.isArray(b.documentIds) ? b.documentIds.map(String) : [];
        const out = createExpenseBatchDraft(handle, {
          title: String(b.title ?? ''),
          documentIds: docIds,
          partyId: b.partyId ? String(b.partyId) : null,
          contractId: b.contractId ? String(b.contractId) : null,
        });
        broadcastUpdate('batch_created');
        sendJson(res, 201, out);
        return;
      }

      // === Invoice Verification Settings & Receipts (keys NEVER returned unmasked!) ===
      if (method === 'GET' && pathname === '/api/verifier/settings') {
        sendJson(res, 200, getMaskedVerifierSettings(handle.dataDir));
        return;
      }
      const invRecMatch = /^\/api\/invoices\/([^/]+)\/verification-receipts$/.exec(pathname);
      if (method === 'GET' && invRecMatch) {
        sendJson(res, 200, {
          receipts: listVerificationReceipts(handle, decodeURIComponent(invRecMatch[1]!)),
        });
        return;
      }

      // === HUMAN-ONLY ACTIONS (NEVER exposed via MCP!) ===
      if (method === 'POST' && pathname === '/api/human/verifier/settings') {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: 'local_owner',
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = saveVerifierSettings(handle.dataDir, b, token);
        broadcastUpdate('verifier_settings_updated');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/human/verifier/clear') {
        const token = issueHumanConfirmation({
          actorId: 'local_owner',
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = clearVerifierCredentials(handle.dataDir, token);
        broadcastUpdate('verifier_settings_cleared');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/human/verifier/reset') {
        const token = issueHumanConfirmation({
          actorId: 'local_owner',
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = resetVerifierToOfflineDefault(handle.dataDir, token);
        broadcastUpdate('verifier_settings_reset');
        sendJson(res, 200, out);
        return;
      }
      const verifyManualMatch = /^\/api\/human\/invoices\/([^/]+)\/verify-manual$/.exec(pathname);
      if (method === 'POST' && verifyManualMatch) {
        const b = await readJsonBody(req);
        const stateRaw = String(b.state ?? '');
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner').trim() || 'local_owner',
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const receipt = recordManualOfficialVerificationHuman(
          handle,
          {
            documentId: decodeURIComponent(verifyManualMatch[1]!),
            state: stateRaw as 'valid' | 'cancelled' | 'red_flushed' | 'mismatch',
            ...(typeof b.note === 'string' ? { note: b.note } : {}),
          },
          token,
        );
        broadcastUpdate('invoice_verified_manual');
        sendJson(res, 200, { ok: true, receipt });
        return;
      }
      const verifyOnlineMatch = /^\/api\/human\/invoices\/([^/]+)\/verify-online$/.exec(pathname);
      if (method === 'POST' && verifyOnlineMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner').trim() || 'local_owner',
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const receipt = await verifyInvoiceOnlineHuman(
          handle,
          {
            documentId: decodeURIComponent(verifyOnlineMatch[1]!),
            ...(typeof b.invoiceCode === 'string' ? { invoiceCode: b.invoiceCode } : {}),
            ...(typeof b.checkCode === 'string' ? { checkCode: b.checkCode } : {}),
          },
          token,
        );
        broadcastUpdate('invoice_verified_online');
        sendJson(res, 200, { ok: true, receipt });
        return;
      }
      const reimMatch = /^\/api\/human\/expense-batches\/([^/]+)\/reimburse$/.exec(pathname);
      if (method === 'POST' && reimMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = reimburseAndPostExpenseBatchHuman(
          handle,
          {
            batchId: decodeURIComponent(reimMatch[1]!),
            period: String(b.period ?? '2026-Q1'),
            entryDate: String(b.entryDate ?? new Date().toISOString().slice(0, 10)),
            acknowledgeTitleMismatch: Boolean(b.acknowledgeTitleMismatch),
          },
          token,
        );
        broadcastUpdate('batch_reimbursed_and_posted');
        sendJson(res, 200, out);
        return;
      }
      const rmExcMatch = /^\/api\/human\/invoices\/([^/]+)\/remove-exception$/.exec(pathname);
      if (method === 'POST' && rmExcMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        removeExceptionDocumentHuman(handle, decodeURIComponent(rmExcMatch[1]!), token);
        broadcastUpdate('exception_removed');
        sendJson(res, 200, { ok: true });
        return;
      }
      const voidBatchMatch = /^\/api\/human\/expense-batches\/([^/]+)\/void$/.exec(pathname);
      if (method === 'POST' && voidBatchMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        voidExpenseBatchHuman(handle, decodeURIComponent(voidBatchMatch[1]!), token);
        broadcastUpdate('batch_voided');
        sendJson(res, 200, { ok: true });
        return;
      }
      const postMatch = /^\/api\/human\/entries\/([^/]+)\/post$/.exec(pathname);
      if (method === 'POST' && postMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: BigInt(String(b.expectedVersion ?? '1')),
        });
        const out = postDraftEntryHuman(handle, decodeURIComponent(postMatch[1]!), token);
        broadcastUpdate('entry_posted');
        sendJson(res, 200, out);
        return;
      }
      const voidEntryMatch = /^\/api\/human\/entries\/([^/]+)\/void$/.exec(pathname);
      if (method === 'POST' && voidEntryMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: BigInt(String(b.expectedVersion ?? '1')),
        });
        const out = voidDraftEntryHuman(
          handle,
          { entryId: decodeURIComponent(voidEntryMatch[1]!), reason: String(b.reason ?? '') },
          token,
        );
        broadcastUpdate('entry_voided');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/human/allocations/allocate') {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const allocId = allocateSettlementHuman(
          handle,
          {
            direction: 'ar_receipt',
            partyId: String(b.partyId ?? ''),
            itemLineId: String(b.itemLineId ?? ''),
            cashLineId: String(b.cashLineId ?? ''),
            allocatedCents: parseYuanToCents(String(b.amountYuan ?? '0')),
            allocatedDate: String(b.allocatedDate ?? new Date().toISOString().slice(0, 10)),
            reason: '老板在本地活表一键确认抵扣',
          },
          token,
        );
        broadcastUpdate('settlement_allocated');
        sendJson(res, 200, { ok: true, allocationId: allocId });
        return;
      }
      if (method === 'POST' && pathname === '/api/human/entries/reverse') {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = reversePostedEntryHuman(
          handle,
          {
            originalEntryId: String(b.originalEntryId ?? ''),
            reversalPeriod: String(b.reversalPeriod ?? ''),
            reversalDate: String(b.reversalDate ?? new Date().toISOString().slice(0, 10)),
            reason: String(b.reason ?? ''),
          },
          token,
        );
        broadcastUpdate('entry_reversed');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/human/periods/close') {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        closePeriodHuman(handle, String(b.period ?? ''), token);
        broadcastUpdate('period_closed');
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === 'POST' && pathname === '/api/human/archives/generate') {
        const b = await readJsonBody(req);
        const out = generateMonthlyArchive(handle, String(b.archiveMonth ?? ''), {
          createdBy: String(b.actorId ?? 'local_owner'),
        });
        broadcastUpdate('archive_generated');
        sendJson(res, 200, out);
        return;
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: msg });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        actualPort = addr.port;
      }
      resolve();
    });
  });

  const url = `http://127.0.0.1:${actualPort}`;
  if (options.openBrowser) {
    openSystemBrowser(url);
  }

  return {
    url,
    port: actualPort,
    host,
    csrfToken,
    async close() {
      clearInterval(watcher);
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      handle.close();
    },
  };
}
