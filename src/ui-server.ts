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
import { openBook, type BookHandle } from './db.js';
import {
  closePeriodHuman,
  getFourNumbersSummary,
  getJournalEntryDetail,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  markMilestoneFulfilled,
  postDraftEntryHuman,
  reversePostedEntryHuman,
  seedDefaultAccounts,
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
} from './contracts.js';
import {
  createExpenseBatchDraft,
  ingestXmlUpload,
  listExpenseBatches,
  listInvoices,
  recordManualPaperExpenseInvoice,
  reimburseExpenseBatchHuman,
  voidExpenseBatchHuman,
} from './expense.js';
import { scanLocalMailFolder } from './mail-intake.js';
import { generateMonthlyArchive, listArchiveBundles } from './archive.js';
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

function buildBootstrapPayload(handle: BookHandle) {
  const profile = handle.db
    .prepare(`SELECT legal_name, tax_id, taxpayer_type, filing_cycle, region FROM company_profile WHERE book_id = ?`)
    .get(handle.bookId) as Record<string, unknown> | undefined;

  const postedRows = handle.db
    .prepare(`SELECT id FROM journal_entries WHERE status = 'posted' ORDER BY entry_date DESC, created_at DESC LIMIT 100`)
    .all() as Array<{ id: string }>;

  const postedEntries = postedRows.map((r) => {
    const detail = getJournalEntryDetail(handle, r.id);
    const postedMeta = handle.db
      .prepare(`SELECT posted_by, posted_at FROM journal_entries WHERE id = ?`)
      .get(r.id) as { posted_by: string | null; posted_at: string | null };
    return { ...detail, postedBy: postedMeta.posted_by, postedAt: postedMeta.posted_at };
  });

  const openPeriods = handle.db
    .prepare(`SELECT period, start_date, end_date FROM accounting_periods WHERE closed = 0 ORDER BY start_date DESC`)
    .all() as Array<{ period: string; start_date: string; end_date: string }>;

  return {
    bookId: handle.bookId,
    profile: profile ?? null,
    customers: listCustomers(handle),
    contracts: listContracts(handle),
    invoices: listInvoices(handle),
    expenseBatches: listExpenseBatches(handle),
    summary: getFourNumbersSummary(handle),
    coverage: ledgerCoverageCheck(handle),
    postedEntries,
    openPeriods,
    archives: listArchiveBundles(handle),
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

      // 2. Origin & CSRF checks for all state-mutating requests
      if (method !== 'GET' && method !== 'HEAD') {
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

      // === Contracts / CLO / IP ===
      if (method === 'POST' && pathname === '/api/contracts') {
        const b = await readJsonBody(req);
        const id = createContractWithMilestones(handle, {
          partyId: String(b.partyId ?? ''),
          title: String(b.title ?? ''),
          contractAmountCents: parseYuanToCents(String(b.contractAmountYuan ?? '0')),
          status: b.status === 'signed' ? 'signed' : 'draft',
          rawText: String(b.rawText ?? ''),
        });
        broadcastUpdate('contract_created');
        sendJson(res, 201, { ok: true, contractId: id });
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
        const xmlText = String(b.xmlText ?? '');
        const out = ingestXmlUpload(handle, {
          originalFilename: filename,
          xmlBuffer: Buffer.from(xmlText, 'utf8'),
          sourceChannel: 'manual_upload',
        });
        broadcastUpdate('invoice_uploaded');
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/api/invoices/scan-mail') {
        const out = scanLocalMailFolder(handle);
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

      // === HUMAN-ONLY ACTIONS (NEVER exposed via MCP!) ===
      const reimMatch = /^\/api\/human\/expense-batches\/([^/]+)\/reimburse$/.exec(pathname);
      if (method === 'POST' && reimMatch) {
        const b = await readJsonBody(req);
        const token = issueHumanConfirmation({
          actorId: String(b.actorId ?? 'local_owner'),
          authContext: 'local_web_human_confirm',
          expectedDraftVersion: 1n,
        });
        const out = reimburseExpenseBatchHuman(
          handle,
          {
            batchId: decodeURIComponent(reimMatch[1]!),
            period: String(b.period ?? '2026-Q1'),
            entryDate: String(b.entryDate ?? new Date().toISOString().slice(0, 10)),
          },
          token,
        );
        broadcastUpdate('batch_reimbursed');
        sendJson(res, 200, out);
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
