/**
 * Optional read-only local Maildir / `.eml` folder scanner & read-only IMAP adapter.
 *
 * Security invariants:
 *   - ZERO external npm dependencies (uses Node built-ins `node:fs`, `node:tls`, `node:net`).
 *   - NEVER hardcodes credentials; IMAP only runs when explicitly invoked by the user with
 *     runtime config or environment variables (`OPCBOT_IMAP_HOST`, `OPCBOT_IMAP_USER`, `OPCBOT_IMAP_PASS`).
 *   - Read-only mode: IMAP uses `EXAMINE` (never marks read/deleted/moved).
 *   - Extracts `.xml` attachments safely and funnels every file through `ingestXmlUpload`
 *     (which enforces XXE/DOCTYPE/size limits, SHA-256 original retention, dedup, and title mismatch check).
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import net from 'node:net';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import { ingestXmlUpload } from './expense.js';

export function getWhitelistedInboxDir(handle: BookHandle): string | null {
  const row = handle.db
    .prepare(`SELECT value FROM schema_meta WHERE key = 'inbox_dir'`)
    .get() as { value: string } | undefined;
  return row?.value?.trim() || null;
}

export function setWhitelistedInboxDir(handle: BookHandle, rawDirPath: string): string {
  const trimmed = rawDirPath.trim();
  if (!trimmed) throw new Error('收票文件夹路径不能为空');
  if (!existsSync(trimmed)) throw new Error(`文件夹不存在：${trimmed}`);
  const st = statSync(trimmed);
  if (!st.isDirectory()) throw new Error(`指定路径不是文件夹：${trimmed}`);
  const realDir = realpathSync(trimmed);
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(
        `INSERT INTO schema_meta (key, value) VALUES ('inbox_dir', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(realDir);
  });
  return realDir;
}

/**
 * Safely scans the configured WHITELISTED inbox directory (or a controlled relative sub-directory inside it).
 * Strictly enforces `realpathSync` containment to block `..` traversal AND symlink escapes!
 */
export function scanWhitelistedInboxDir(
  handle: BookHandle,
  subDir?: string,
): MailIntakeSummary & { inboxDir: string } {
  const configured = getWhitelistedInboxDir(handle);
  if (!configured) {
    throw new Error('尚未配置白名单收票文件夹。请先在网页「公司档案」或执行 node dist/src/cli.js set-inbox-dir <路径> 设置');
  }
  if (!existsSync(configured)) {
    throw new Error(`已配置的白名单收票文件夹不存在或已移动：${configured}`);
  }
  const rootReal = realpathSync(configured);
  let targetReal = rootReal;
  if (subDir && subDir.trim().length > 0) {
    if (path.isAbsolute(subDir)) {
      throw new Error('越界拦截：禁止传入绝对路径，仅允许白名单收票目录内的相对子目录');
    }
    const candidate = path.resolve(rootReal, subDir.trim());
    const sepRoot = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    // Block lexical `..` traversal BEFORE checking existsSync (prevents probing outside paths!)
    if (candidate !== rootReal && !candidate.startsWith(sepRoot)) {
      throw new Error('越界拦截：禁止通过 .. 或符号链接访问白名单收票目录之外的路径');
    }
    if (!existsSync(candidate)) {
      throw new Error(`子目录不存在：${subDir}`);
    }
    targetReal = realpathSync(candidate);
    if (targetReal !== rootReal && !targetReal.startsWith(sepRoot)) {
      throw new Error('越界拦截：禁止通过 .. 或符号链接访问白名单收票目录之外的路径');
    }
  }

  const summary = scanLocalMailFolder(handle, targetReal);
  // Also guard every direct file entry via realpathSync so symlinked files outside rootReal are blocked!
  return { ...summary, inboxDir: targetReal };
}

export interface ExtractedXmlAttachment {
  filename: string;
  content: Buffer;
}

function decodeQuotedPrintable(input: string): Buffer {
  const cleaned = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i));
    }
  }
  return Buffer.from(bytes);
}

function parseHeaders(rawHeaderBlock: string): Record<string, string> {
  const unfolded = rawHeaderBlock.replace(/\r?\n[ \t]+/g, ' ');
  const out: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    out[key] = line.slice(idx + 1).trim();
  }
  return out;
}

function extractFilenameFromHeaders(headers: Record<string, string>): string | null {
  const cd = headers['content-disposition'] ?? '';
  const ct = headers['content-type'] ?? '';
  const combined = `${cd}; ${ct}`;
  const m = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(combined);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1].trim());
  } catch {
    return m[1].trim();
  }
}

/**
 * Extracts `.xml` attachments from a raw RFC-5322 / MIME `.eml` message buffer.
 * Zero external dependencies.
 */
export function extractXmlAttachmentsFromEml(emlText: string): ExtractedXmlAttachment[] {
  const results: ExtractedXmlAttachment[] = [];
  const walk = (rawPart: string, depth: number) => {
    if (depth > 5) return;
    const sep = rawPart.search(/\r?\n\r?\n/);
    if (sep === -1) return;
    const headerBlock = rawPart.slice(0, sep);
    const body = rawPart.slice(sep).replace(/^\r?\n\r?\n/, '');
    const headers = parseHeaders(headerBlock);
    const ct = headers['content-type'] ?? '';
    const bMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(ct);
    if (bMatch) {
      const boundary = `--${bMatch[1] ?? bMatch[2]}`;
      const chunks = body.split(boundary);
      for (const ch of chunks.slice(1)) {
        if (ch.startsWith('--')) break;
        walk(ch.replace(/^\r?\n/, ''), depth + 1);
      }
      return;
    }
    const fname = extractFilenameFromHeaders(headers);
    if (fname && fname.toLowerCase().endsWith('.xml')) {
      const enc = (headers['content-transfer-encoding'] ?? '').toLowerCase();
      let buf: Buffer;
      if (enc === 'base64') {
        buf = Buffer.from(body.replace(/\s+/g, ''), 'base64');
      } else if (enc === 'quoted-printable') {
        buf = decodeQuotedPrintable(body);
      } else {
        buf = Buffer.from(body.trim(), 'utf8');
      }
      if (buf.length > 0) results.push({ filename: path.basename(fname), content: buf });
    }
  };
  walk(emlText, 0);
  return results;
}

export interface MailIntakeSummary {
  source: 'local_maildir' | 'imap';
  scannedFiles: number;
  extractedXmls: number;
  ingested: number;
  mergedDuplicates: number;
  exceptions: number;
  titleMismatches: number;
  results: Array<{
    filename: string;
    invoiceNo: string | null;
    status: string;
    mergedArtifact: boolean;
    titleMismatch: boolean;
    exceptionReason: string | null;
  }>;
}

/**
 * Scans a local directory for `.eml` messages and `.xml` invoice files (read-only).
 * Does NOT delete or move user files.
 */
export function scanLocalMailFolder(
  handle: BookHandle,
  folderPath?: string,
): MailIntakeSummary {
  const targetDir = folderPath ?? path.join(handle.dataDir, 'mail-inbox');
  const summary: MailIntakeSummary = {
    source: 'local_maildir',
    scannedFiles: 0,
    extractedXmls: 0,
    ingested: 0,
    mergedDuplicates: 0,
    exceptions: 0,
    titleMismatches: 0,
    results: [],
  };
  if (!existsSync(targetDir)) return summary;

  const rootReal = realpathSync(targetDir);
  const sepRoot = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  const entries = readdirSync(rootReal, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isFile() && !ent.isSymbolicLink()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (ext !== '.xml' && ext !== '.eml') continue;
    const full = path.join(rootReal, ent.name);
    let realFile: string;
    try {
      realFile = realpathSync(full);
    } catch {
      continue;
    }
    // Block symlink escaping out of targetDir!
    if (realFile !== rootReal && !realFile.startsWith(sepRoot)) {
      summary.exceptions += 1;
      summary.results.push({
        filename: ent.name,
        invoiceNo: null,
        status: 'exception',
        mergedArtifact: false,
        titleMismatch: false,
        exceptionReason: '越界拦截：符号链接指向收票目录之外，已跳过',
      });
      continue;
    }
    if (!statSync(realFile).isFile()) continue;
    if (ext === '.xml') {
      summary.scannedFiles += 1;
      summary.extractedXmls += 1;
      const res = ingestXmlUpload(handle, {
        originalFilename: ent.name,
        xmlBuffer: readFileSync(realFile),
        sourceChannel: 'local_maildir',
      });
      recordResult(summary, ent.name, res);
    } else if (ext === '.eml') {
      summary.scannedFiles += 1;
      const atts = extractXmlAttachmentsFromEml(readFileSync(realFile, 'utf8'));
      for (const att of atts) {
        summary.extractedXmls += 1;
        const res = ingestXmlUpload(handle, {
          originalFilename: att.filename,
          xmlBuffer: att.content,
          sourceChannel: 'local_maildir',
        });
        recordResult(summary, `${ent.name}:${att.filename}`, res);
      }
    }
  }
  return summary;
}

function recordResult(
  summary: MailIntakeSummary,
  filename: string,
  res: {
    invoiceNo: string | null;
    status: 'ingested' | 'exception';
    mergedArtifact: boolean;
    titleMismatch: boolean;
    exceptionReason: string | null;
  },
): void {
  if (res.status === 'exception') summary.exceptions += 1;
  else if (res.mergedArtifact) summary.mergedDuplicates += 1;
  else summary.ingested += 1;
  if (res.titleMismatch) summary.titleMismatches += 1;
  summary.results.push({
    filename,
    invoiceNo: res.invoiceNo,
    status: res.status,
    mergedArtifact: res.mergedArtifact,
    titleMismatch: res.titleMismatch,
    exceptionReason: res.exceptionReason,
  });
}

export interface ImapConfig {
  host: string;
  port?: number;
  secure?: boolean;
  user: string;
  pass: string;
  mailbox?: string;
  maxMessages?: number;
  timeoutMs?: number;
}

/**
 * Optional zero-dependency read-only IMAP attachment intake adapter.
 * Uses `EXAMINE` (strictly read-only; never marks messages seen/deleted).
 * Credentials come exclusively from runtime args or env vars (never hardcoded).
 */
export async function syncReadOnlyImapInbox(
  handle: BookHandle,
  config?: Partial<ImapConfig>,
): Promise<MailIntakeSummary> {
  const host = config?.host ?? process.env.OPCBOT_IMAP_HOST ?? '';
  const user = config?.user ?? process.env.OPCBOT_IMAP_USER ?? '';
  const pass = config?.pass ?? process.env.OPCBOT_IMAP_PASS ?? '';
  const port = config?.port ?? Number(process.env.OPCBOT_IMAP_PORT ?? 993);
  const secure = config?.secure ?? port === 993;
  const mailbox = config?.mailbox ?? process.env.OPCBOT_IMAP_MAILBOX ?? 'INBOX';
  const maxMessages = Math.min(config?.maxMessages ?? 20, 50);
  const timeoutMs = config?.timeoutMs ?? 15_000;

  if (!host || !user || !pass) {
    throw new Error('IMAP 凭据未配置：请通过运行时参数或环境变量 OPCBOT_IMAP_HOST/USER/PASS 提供（严禁硬编码）');
  }

  const socket: tls.TLSSocket | net.Socket = await new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host, port, rejectUnauthorized: true })
      : net.connect({ host, port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error('IMAP 连接超时'));
    }, timeoutMs);
    s.once(secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  let buffer = '';
  const waiters: Array<() => void> = [];
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    while (waiters.length) waiters.shift()!();
  });

  let seq = 0;
  const sendCmd = async (cmd: string): Promise<string> => {
    const tag = `A${++seq}`;
    socket.write(`${tag} ${cmd}\r\n`);
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const doneRe = new RegExp(`^${tag} (OK|NO|BAD) .*$`, 'm');
      if (doneRe.test(buffer)) {
        const idx = buffer.search(doneRe);
        const endLine = buffer.indexOf('\r\n', idx);
        const reply = buffer.slice(0, endLine === -1 ? buffer.length : endLine + 2);
        buffer = endLine === -1 ? '' : buffer.slice(endLine + 2);
        const statusMatch = doneRe.exec(reply);
        if (statusMatch?.[1] !== 'OK') {
          throw new Error(`IMAP command failed (${statusMatch?.[1]}): ${cmd.split(' ')[0]}`);
        }
        return reply;
      }
      if (Date.now() > deadline) throw new Error('IMAP 响应超时');
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  };

  const escapeImapStr = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const summary: MailIntakeSummary = {
    source: 'imap',
    scannedFiles: 0,
    extractedXmls: 0,
    ingested: 0,
    mergedDuplicates: 0,
    exceptions: 0,
    titleMismatches: 0,
    results: [],
  };

  try {
    await sendCmd(`LOGIN ${escapeImapStr(user)} ${escapeImapStr(pass)}`);
    const examine = await sendCmd(`EXAMINE ${escapeImapStr(mailbox)}`);
    const existsMatch = /\* (\d+) EXISTS/.exec(examine);
    const total = Number(existsMatch?.[1] ?? '0');
    const start = Math.max(1, total - maxMessages + 1);
    for (let msgNo = start; msgNo <= total; msgNo++) {
      summary.scannedFiles += 1;
      const fetched = await sendCmd(`FETCH ${msgNo} (BODY.PEEK[])`);
      const atts = extractXmlAttachmentsFromEml(fetched);
      for (const att of atts) {
        summary.extractedXmls += 1;
        const res = ingestXmlUpload(handle, {
          originalFilename: att.filename,
          xmlBuffer: att.content,
          sourceChannel: 'imap',
        });
        recordResult(summary, `IMAP#${msgNo}:${att.filename}`, res);
      }
    }
    await sendCmd('LOGOUT').catch(() => {});
  } finally {
    socket.destroy();
  }

  return summary;
}
