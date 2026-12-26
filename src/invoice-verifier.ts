/**
 * Dual-mode compliant invoice verification channel (zero runtime npm dependencies).
 *
 * Modes:
 *   - Mode A (0-yuan default, offline): Official China Tax Portal helper (`https://inv-veri.chinatax.gov.cn/`)
 *     where the user opens the official page in their own browser and records the human verification result.
 *     NEVER scrapes, automates CAPTCHAs, or sends requests to chinatax.
 *   - Mode B (optional BYO-Key cloud): `InvoiceVerifierProvider` abstraction with:
 *       * `disabled` (default: zero outbound requests)
 *       * `tencent_cloud` (Node `node:crypto` TC3-HMAC-SHA256 signing, pinned host `ocr.tencentcloudapi.com`)
 *       * (Aliyun Market parked per SYZ-551 decision `tencent-fix-aliyun-park`; future vendor plugs into `InvoiceVerifierProvider`.)
 *
 * Security invariants:
 *   - Credentials live ONLY in `<dataDir>/verifier-credentials.json` (0600 on POSIX), NEVER in SQLite,
 *     CSVs, Markdown exports, monthly archive bundles, backups, or stderr logs.
 *   - Anti-SSRF: HTTPS only, strict host allowlist, no IP literals/localhost/custom ports, `redirect: 'manual'`
 *     so redirects to non-allowlisted hosts are impossible.
 *   - MCP / AI isolation: human confirmation token required to modify settings, record manual checks, or
 *     invoke online cloud checks; errors NEVER silently fabricate `verified`.
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BookHandle } from './db.js';
import { ensurePrivateFile, withWriteTransaction } from './db.js';
import { formatCentsToYuan } from './money.js';
import { assertHumanConfirmation, type HumanConfirmationToken, writeAuditLog } from './ledger.js';

export const OFFICIAL_CHINATAX_VERIFY_URL = 'https://inv-veri.chinatax.gov.cn/';
export const VERIFIER_CREDENTIALS_FILENAME = 'verifier-credentials.json';
export const TENCENT_VERIFY_HOST = 'ocr.tencentcloudapi.com';
export const TENCENT_VERIFY_SERVICE = 'ocr';
export const TENCENT_VERIFY_ACTION = 'VatInvoiceVerifyNew';
export const TENCENT_VERIFY_VERSION = '2018-11-19';
export const TENCENT_DEFAULT_REGION = 'ap-guangzhou';
export const VERIFY_TIMEOUT_MS = 15_000;

export type VerifierMode = 'disabled' | 'tencent_cloud';
export type VerifyChannel = 'manual_official' | 'tencent_cloud';
export type VerifyState = 'unverified' | 'valid' | 'cancelled' | 'red_flushed' | 'mismatch' | 'error';
export type RecordedVerifyState = Exclude<VerifyState, 'unverified'>;

export const TENCENT_ALLOWED_HOSTS: ReadonlySet<string> = new Set([TENCENT_VERIFY_HOST]);

export class VerifierSecurityError extends Error {
  readonly code = 'VERIFIER_SECURITY_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'VerifierSecurityError';
  }
}

export interface VerifierCredentialsFile {
  mode: VerifierMode;
  tencentSecretId?: string;
  tencentSecretKey?: string;
  tencentRegion?: string;
  updatedAt: string;
}

export interface MaskedVerifierSettings {
  mode: VerifierMode;
  configured: boolean;
  hasTencentSecretId: boolean;
  hasTencentSecretKey: boolean;
  tencentSecretIdMasked: string;
  tencentSecretKeyMasked: string;
  tencentRegion: string;
  allowedHosts: string[];
  officialVerifyUrl: string;
  updatedAt: string | null;
}

export interface InvoiceVerifyRequest {
  documentId: string;
  invoiceNo: string;
  invoiceCode?: string | null;
  invoiceKind: string | null;
  issueDate: string;
  amountExTaxYuan: string;
  amountIncTaxYuan: string;
  totalTaxYuan?: string;
  checkCode?: string | null;
  sellerTaxId?: string | null;
  buyerTaxId?: string | null;
  buyerName?: string | null;
}

export interface InvoiceVerifyResult {
  channel: 'tencent_cloud';
  state: RecordedVerifyState;
  summary: string;
  providerCode?: string;
  providerRequestId?: string;
  rawVerifiedDate?: string;
}

export interface InvoiceVerifierProvider {
  readonly mode: VerifierMode;
  readonly allowedHosts: readonly string[];
  verify(req: InvoiceVerifyRequest, fetchFn?: typeof fetch): Promise<InvoiceVerifyResult>;
}

export interface VerificationReceiptRecord {
  id: string;
  documentId: string;
  invoiceNo: string | null;
  channel: VerifyChannel;
  state: RecordedVerifyState;
  verifiedBy: string;
  verifiedAt: string;
  summary: string;
  receiptSha256: string;
  createdAt: string;
  terminalPreserved?: boolean;
}

const VERIFY_CHANNEL_CN: Record<VerifyChannel, string> = {
  manual_official: '税局官网人工核对',
  tencent_cloud: '腾讯云发票验真',
};

const VERIFY_STATE_CN: Record<VerifyState, string> = {
  unverified: '未查验真伪',
  valid: '已验真有效',
  cancelled: '已作废（禁报销）',
  red_flushed: '已红冲（禁报销）',
  mismatch: '票面信息不符',
  error: '验真失败/异常',
};

export function formatVerifyStateLabel(state: string | null | undefined, channel?: string | null): string {
  const s = (state || 'unverified') as VerifyState;
  const base = VERIFY_STATE_CN[s] ?? s;
  if (s === 'unverified') return base;
  if (channel && channel in VERIFY_CHANNEL_CN) {
    return `${base}（${VERIFY_CHANNEL_CN[channel as VerifyChannel]}）`;
  }
  return base;
}

export function isInvoiceBlockedByVerification(verifyState: string | null | undefined): boolean {
  return verifyState === 'cancelled' || verifyState === 'red_flushed';
}

export function maskSecret(raw: string | undefined | null): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  if (s.length <= 8) return '*'.repeat(Math.max(4, s.length));
  if (s.length <= 12) return `${s.slice(0, 2)}****${s.slice(-2)}`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

export function scrubSecrets(text: string, creds?: VerifierCredentialsFile | null): string {
  let out = text;
  const candidates = [
    creds?.tencentSecretId,
    creds?.tencentSecretKey,
  ];
  for (const c of candidates) {
    const t = (c ?? '').trim();
    if (t.length >= 4) {
      out = out.replaceAll(t, '[REDACTED]');
    }
  }
  return out;
}

function isIpOrLocalhost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':')) return true; // IPv6 literal
  return false;
}

/**
 * Strict anti-SSRF validator: HTTPS only, allowlisted host only, no credentials, no IP/localhost,
 * no non-default ports.
 */
export function validateAllowlistedHttpsUrl(
  urlStr: string,
  provider: 'tencent_cloud',
): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new VerifierSecurityError(`非法查验请求地址：无法解析 URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new VerifierSecurityError(`SSRF 防护拦截：仅允许 HTTPS 协议（拒绝 ${parsed.protocol}）`);
  }
  if (parsed.username || parsed.password) {
    throw new VerifierSecurityError('SSRF 防护拦截：禁止在查验地址中携带用户名或密码');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new VerifierSecurityError(`SSRF 防护拦截：禁止非 443 端口（${parsed.port}）`);
  }
  const host = parsed.hostname.toLowerCase();
  if (isIpOrLocalhost(host)) {
    throw new VerifierSecurityError(`SSRF 防护拦截：禁止访问本地/内网/IP 地址（${host}）`);
  }
  const allowed = TENCENT_ALLOWED_HOSTS;
  if (!allowed.has(host)) {
    throw new VerifierSecurityError(
      `SSRF 防护拦截：目标主机 ${host} 不在 ${provider} 官方白名单内（允许：${[...allowed].join(', ')}）`,
    );
  }
  return parsed;
}

function assertRedirectBlocked(
  res: Response,
  provider: 'tencent_cloud',
): void {
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? '';
    let detail = `HTTP ${res.status} 重定向`;
    if (loc) {
      try {
        validateAllowlistedHttpsUrl(loc, provider);
        detail += `（已拒绝自动跳转至 ${new URL(loc).hostname}）`;
      } catch (e) {
        detail += `（已拦截危险跳转：${e instanceof Error ? e.message : String(e)}）`;
      }
    }
    throw new VerifierSecurityError(`SSRF 防护拦截：云查验请求禁止跟随重定向 — ${detail}`);
  }
}

export function getCredentialsFilePath(dataDir: string): string {
  return path.join(dataDir, VERIFIER_CREDENTIALS_FILENAME);
}

export function loadVerifierCredentials(dataDir: string): VerifierCredentialsFile {
  const credPath = getCredentialsFilePath(dataDir);
  if (!existsSync(credPath)) {
    return { mode: 'disabled', updatedAt: '' };
  }
  try {
    const raw = JSON.parse(readFileSync(credPath, 'utf8')) as Partial<VerifierCredentialsFile>;
    const mode: VerifierMode = raw.mode === 'tencent_cloud' ? 'tencent_cloud' : 'disabled';
    return {
      mode,
      ...(typeof raw.tencentSecretId === 'string' && raw.tencentSecretId.trim()
        ? { tencentSecretId: raw.tencentSecretId.trim() }
        : {}),
      ...(typeof raw.tencentSecretKey === 'string' && raw.tencentSecretKey.trim()
        ? { tencentSecretKey: raw.tencentSecretKey.trim() }
        : {}),
      ...(typeof raw.tencentRegion === 'string' && raw.tencentRegion.trim()
        ? { tencentRegion: raw.tencentRegion.trim() }
        : {}),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    };
  } catch {
    return { mode: 'disabled', updatedAt: '' };
  }
}

export function isVerifierConfigured(creds: VerifierCredentialsFile): boolean {
  if (creds.mode === 'tencent_cloud') {
    return Boolean(creds.tencentSecretId && creds.tencentSecretKey);
  }
  return false;
}

export function getMaskedVerifierSettings(dataDir: string): MaskedVerifierSettings {
  const creds = loadVerifierCredentials(dataDir);
  const allowedHosts = creds.mode === 'tencent_cloud' ? [...TENCENT_ALLOWED_HOSTS] : [];
  return {
    mode: creds.mode,
    configured: isVerifierConfigured(creds),
    hasTencentSecretId: Boolean(creds.tencentSecretId),
    hasTencentSecretKey: Boolean(creds.tencentSecretKey),
    tencentSecretIdMasked: maskSecret(creds.tencentSecretId),
    tencentSecretKeyMasked: maskSecret(creds.tencentSecretKey),
    tencentRegion: creds.tencentRegion || TENCENT_DEFAULT_REGION,
    allowedHosts,
    officialVerifyUrl: OFFICIAL_CHINATAX_VERIFY_URL,
    updatedAt: creds.updatedAt || null,
  };
}

const ALLOWED_SETTING_KEYS = new Set([
  'mode',
  'tencentSecretId',
  'tencentSecretKey',
  'tencentRegion',
]);

export function saveVerifierSettings(
  dataDir: string,
  input: Record<string, unknown>,
  confirmation: HumanConfirmationToken,
): MaskedVerifierSettings {
  assertHumanConfirmation(confirmation);
  for (const k of Object.keys(input)) {
    if (!ALLOWED_SETTING_KEYS.has(k)) {
      throw new VerifierSecurityError(
        `安全拦截：不允许配置参数 "${k}"（严禁自定义查验 URL 或未启用通道参数以防 SSRF）`,
      );
    }
  }
  const modeRaw = String(input.mode ?? 'disabled');
  if (modeRaw !== 'disabled' && modeRaw !== 'tencent_cloud') {
    throw new Error(`不支持的查验模式：${modeRaw}（当前仅支持 disabled 或 tencent_cloud）`);
  }
  const existing = loadVerifierCredentials(dataDir);
  const next: VerifierCredentialsFile = {
    mode: modeRaw,
    updatedAt: new Date().toISOString(),
  };

  // Preserve existing secret when UI submits blank input while keeping credential
  const tcId =
    typeof input.tencentSecretId === 'string' && input.tencentSecretId.trim()
      ? input.tencentSecretId.trim()
      : existing.tencentSecretId;
  const tcKey =
    typeof input.tencentSecretKey === 'string' && input.tencentSecretKey.trim()
      ? input.tencentSecretKey.trim()
      : existing.tencentSecretKey;
  const tcRegionRaw =
    typeof input.tencentRegion === 'string' && input.tencentRegion.trim()
      ? input.tencentRegion.trim()
      : existing.tencentRegion || TENCENT_DEFAULT_REGION;
  if (!/^[a-z]{2}-[a-z0-9-]+$/.test(tcRegionRaw)) {
    throw new Error(`腾讯云地域格式无效：${tcRegionRaw}`);
  }

  if (tcId) next.tencentSecretId = tcId;
  if (tcKey) next.tencentSecretKey = tcKey;
  next.tencentRegion = tcRegionRaw;

  if (next.mode === 'tencent_cloud' && (!next.tencentSecretId || !next.tencentSecretKey)) {
    throw new Error('启用腾讯云查验通道前，请填写完整的 SecretId 与 SecretKey');
  }

  const credPath = getCredentialsFilePath(dataDir);
  writeFileSync(credPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  ensurePrivateFile(credPath);
  return getMaskedVerifierSettings(dataDir);
}

export function clearVerifierCredentials(
  dataDir: string,
  confirmation: HumanConfirmationToken,
): MaskedVerifierSettings {
  assertHumanConfirmation(confirmation);
  const credPath = getCredentialsFilePath(dataDir);
  if (existsSync(credPath)) {
    unlinkSync(credPath);
  }
  return getMaskedVerifierSettings(dataDir);
}

export function resetVerifierToOfflineDefault(
  dataDir: string,
  confirmation: HumanConfirmationToken,
): MaskedVerifierSettings {
  assertHumanConfirmation(confirmation);
  const existing = loadVerifierCredentials(dataDir);
  const credPath = getCredentialsFilePath(dataDir);
  if (!existsSync(credPath)) {
    return getMaskedVerifierSettings(dataDir);
  }
  // Only switch mode back to 'disabled' while preserving saved credentials for easy re-enable!
  const next: VerifierCredentialsFile = {
    ...existing,
    mode: 'disabled',
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(credPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  ensurePrivateFile(credPath);
  return getMaskedVerifierSettings(dataDir);
}

// === Tencent Cloud TC3-HMAC-SHA256 Signing (node:crypto, zero dependencies) ===

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

export interface TencentTc3HeaderInput {
  secretId: string;
  secretKey: string;
  payload: string;
  timestamp: number; // Unix seconds
  region?: string;
  action?: string;
  version?: string;
  host?: string;
  service?: string;
}

export function buildTencentTc3Headers(input: TencentTc3HeaderInput): {
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  credentialScope: string;
  signature: string;
} {
  const host = input.host ?? TENCENT_VERIFY_HOST;
  if (!TENCENT_ALLOWED_HOSTS.has(host.toLowerCase())) {
    throw new VerifierSecurityError(`SSRF 防护拦截：腾讯云主机必须在白名单内（${host}）`);
  }
  const service = input.service ?? TENCENT_VERIFY_SERVICE;
  const action = input.action ?? TENCENT_VERIFY_ACTION;
  const version = input.version ?? TENCENT_VERIFY_VERSION;
  const region = input.region ?? TENCENT_DEFAULT_REGION;
  const algorithm = 'TC3-HMAC-SHA256';
  const contentType = 'application/json; charset=utf-8';
  const date = new Date(input.timestamp * 1000).toISOString().slice(0, 10);

  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const hashedRequestPayload = sha256Hex(input.payload);
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedRequestPayload,
  ].join('\n');

  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    algorithm,
    String(input.timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmacSha256(`TC3${input.secretKey}`, date);
  const secretService = hmacSha256(secretDate, service);
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = createHmac('sha256', secretSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization = `${algorithm} Credential=${input.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    headers: {
      Authorization: authorization,
      'Content-Type': contentType,
      Host: host,
      'X-TC-Action': action,
      'X-TC-Version': version,
      'X-TC-Timestamp': String(input.timestamp),
      'X-TC-Region': region,
    },
    canonicalRequest,
    stringToSign,
    credentialScope,
    signature,
  };
}

function checkRemoteAmount(
  remoteVal: string | number | undefined | null,
  expectedVal: string,
): 'ok' | 'mismatch' | 'invalid' {
  const cleaned = String(remoteVal ?? '').replaceAll(',', '').trim();
  if (!cleaned) return 'invalid';
  const r = Number(cleaned);
  const exp = Number(expectedVal.replaceAll(',', '').trim());
  if (!Number.isFinite(r) || !Number.isFinite(exp)) return 'invalid';
  return Math.abs(r - exp) <= 0.01 ? 'ok' : 'mismatch';
}

function normalizeVerifyDate(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{8}/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const m = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(s);
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  return s;
}

/**
 * Strictly parses Tencent Cloud OCR `VatInvoiceVerifyNew` official response schema
 * (`https://cloud.tencent.com/document/product/866/73674` & `.../33527`).
 *
 * Official contract:
 *   - `Response.Error.Code === 'FailedOperation.InvoiceMismatch'` -> `state: 'mismatch'`
 *   - Other `Response.Error` -> `state: 'error'`
 *   - `Response.Invoice` must be a non-empty object with explicit:
 *       * `IsAbandoned`: `'Y'` (cancelled), `'H'|'HP'|'HF'` (red_flushed), `'N'` (valid candidate);
 *         missing/unknown -> `'error'` (NEVER fabricate `valid`!).
 *       * `Number`: must be present and equal `req.invoiceNo`; missing -> `'error'`, different -> `'mismatch'`.
 *       * `Date`: must be present and equal `req.issueDate`; missing -> `'error'`, different -> `'mismatch'`.
 *       * `AmountWithoutTax` / `AmountWithTax`: at least one must be present and match within ±0.01.
 */
export function parseTencentVerifyResponse(
  json: unknown,
  req: InvoiceVerifyRequest,
): InvoiceVerifyResult {
  const root = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const resp = (root.Response && typeof root.Response === 'object' ? root.Response : root) as Record<string, unknown>;
  const requestId = typeof resp.RequestId === 'string' ? resp.RequestId : undefined;

  if (resp.Error && typeof resp.Error === 'object') {
    const err = resp.Error as Record<string, unknown>;
    const code = String(err.Code ?? 'UnknownError').trim();
    const msg = String(err.Message ?? '腾讯云返回错误').trim();
    if (code === 'FailedOperation.InvoiceMismatch' || code.endsWith('.InvoiceMismatch')) {
      return {
        channel: 'tencent_cloud',
        state: 'mismatch',
        summary: `腾讯云验真不符（${code}）：${msg || '发票数据不一致'}`,
        providerCode: code,
        ...(requestId ? { providerRequestId: requestId } : {}),
      };
    }
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: `腾讯云验真失败（${code}）：${msg}`,
      providerCode: code,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }

  const inv = resp.Invoice as Record<string, unknown> | undefined;
  if (!inv || typeof inv !== 'object' || Array.isArray(inv) || Object.keys(inv).length === 0) {
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: '腾讯云响应缺少有效的发票详情对象（Response.Invoice 为空），未标记为已验真',
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }

  // 1. Official IsAbandoned enum: Y=作废, H/HP/HF=红冲, N=未作废(正常)
  const abandonedRaw = typeof inv.IsAbandoned === 'string' ? inv.IsAbandoned.trim().toUpperCase() : '';
  if (abandonedRaw === 'Y') {
    return {
      channel: 'tencent_cloud',
      state: 'cancelled',
      summary: `腾讯云验真结果：发票 ${req.invoiceNo} 已作废（IsAbandoned=Y，严禁入账报销）`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }
  if (abandonedRaw === 'H' || abandonedRaw === 'HP' || abandonedRaw === 'HF') {
    const redLabel =
      abandonedRaw === 'HF' ? '全额红冲' : abandonedRaw === 'HP' ? '部分红冲' : '已红冲';
    return {
      channel: 'tencent_cloud',
      state: 'red_flushed',
      summary: `腾讯云验真结果：发票 ${req.invoiceNo} ${redLabel}（IsAbandoned=${abandonedRaw}，严禁入账报销）`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }
  if (abandonedRaw !== 'N') {
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: `腾讯云响应缺少明确的作废/红冲状态字段（IsAbandoned="${abandonedRaw || '空'}"），未标记为已验真`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }

  // 2. Official invoice number check (must exist and match!)
  const remoteNo = typeof inv.Number === 'string' || typeof inv.Number === 'number'
    ? String(inv.Number).trim()
    : '';
  if (!remoteNo) {
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: '腾讯云响应缺少发票号码（Invoice.Number），未标记为已验真',
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }
  if (remoteNo.toUpperCase() !== req.invoiceNo.trim().toUpperCase()) {
    return {
      channel: 'tencent_cloud',
      state: 'mismatch',
      summary: `腾讯云验真不符：发票号码本地 ${req.invoiceNo} ≠ 云端 ${remoteNo}`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }

  // 3. Official issue date check (must exist and match!)
  const remoteDateRaw = inv.Date !== undefined && inv.Date !== null ? String(inv.Date).trim() : '';
  const remoteDate = normalizeVerifyDate(remoteDateRaw);
  if (!remoteDate) {
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: '腾讯云响应缺少开票日期（Invoice.Date），未标记为已验真',
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }
  if (req.issueDate && remoteDate !== req.issueDate) {
    return {
      channel: 'tencent_cloud',
      state: 'mismatch',
      summary: `腾讯云验真不符：开票日期本地 ${req.issueDate} ≠ 云端 ${remoteDate}`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }

  // 4. Official amount fields check (at least one must be present, and every present one must match!)
  const hasEx = inv.AmountWithoutTax !== undefined && inv.AmountWithoutTax !== null && String(inv.AmountWithoutTax).trim() !== '';
  const hasInc = inv.AmountWithTax !== undefined && inv.AmountWithTax !== null && String(inv.AmountWithTax).trim() !== '';
  if (!hasEx && !hasInc) {
    return {
      channel: 'tencent_cloud',
      state: 'error',
      summary: '腾讯云响应缺少金额字段（AmountWithoutTax / AmountWithTax），未标记为已验真',
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  }
  if (hasEx) {
    const exRes = checkRemoteAmount(inv.AmountWithoutTax as string | number, req.amountExTaxYuan);
    if (exRes === 'invalid') {
      return {
        channel: 'tencent_cloud',
        state: 'error',
        summary: `腾讯云响应金额字段异常（AmountWithoutTax="${String(inv.AmountWithoutTax)}"），未标记为已验真`,
        ...(requestId ? { providerRequestId: requestId } : {}),
      };
    }
    if (exRes === 'mismatch') {
      return {
        channel: 'tencent_cloud',
        state: 'mismatch',
        summary: `腾讯云验真不符：不含税金额本地 ${req.amountExTaxYuan} ≠ 云端 ${String(inv.AmountWithoutTax)}`,
        ...(requestId ? { providerRequestId: requestId } : {}),
      };
    }
  }
  if (hasInc) {
    const incRes = checkRemoteAmount(inv.AmountWithTax as string | number, req.amountIncTaxYuan);
    if (incRes === 'invalid') {
      return {
        channel: 'tencent_cloud',
        state: 'error',
        summary: `腾讯云响应金额字段异常（AmountWithTax="${String(inv.AmountWithTax)}"），未标记为已验真`,
        ...(requestId ? { providerRequestId: requestId } : {}),
      };
    }
    if (incRes === 'mismatch') {
      return {
        channel: 'tencent_cloud',
        state: 'mismatch',
        summary: `腾讯云验真不符：价税合计本地 ${req.amountIncTaxYuan} ≠ 云端 ${String(inv.AmountWithTax)}`,
        ...(requestId ? { providerRequestId: requestId } : {}),
      };
    }
  }

  return {
    channel: 'tencent_cloud',
    state: 'valid',
    summary: `腾讯云验真通过：发票 ${req.invoiceNo} 真实有效（IsAbandoned=N）`,
    ...(requestId ? { providerRequestId: requestId } : {}),
    rawVerifiedDate: new Date().toISOString(),
  };
}

export class DisabledVerifierProvider implements InvoiceVerifierProvider {
  readonly mode = 'disabled' as const;
  readonly allowedHosts: readonly string[] = [];
  async verify(): Promise<InvoiceVerifyResult> {
    throw new Error('当前处于离线默认模式（已关闭在线查验），请先在「查验通道设置」配置云厂商 Key，或使用「官网查验辅助」。');
  }
}

export function resolveTencentInvoiceKind(
  invoiceNo: string,
  invoiceKind: string | null | undefined,
): { kindCode: '01' | '04' | '08' | '10'; isAllDigital: boolean; requiresCheckCode: boolean } {
  const isAllDigital = /^\d{20}$/.test(invoiceNo.trim());
  const isSpecial = invoiceKind === 'special' || invoiceKind === 'red_special';
  if (isAllDigital) {
    return {
      kindCode: isSpecial ? '08' : '10',
      isAllDigital: true,
      requiresCheckCode: false,
    };
  }
  return {
    kindCode: isSpecial ? '01' : '04',
    isAllDigital: false,
    requiresCheckCode: !isSpecial,
  };
}

export class TencentCloudVerifierProvider implements InvoiceVerifierProvider {
  readonly mode = 'tencent_cloud' as const;
  readonly allowedHosts: readonly string[] = [...TENCENT_ALLOWED_HOSTS];
  constructor(
    private readonly creds: { secretId: string; secretKey: string; region?: string },
  ) {}

  async verify(req: InvoiceVerifyRequest, fetchFn: typeof fetch = fetch): Promise<InvoiceVerifyResult> {
    const endpoint = `https://${TENCENT_VERIFY_HOST}/`;
    validateAllowlistedHttpsUrl(endpoint, 'tencent_cloud');

    const { kindCode, isAllDigital, requiresCheckCode } = resolveTencentInvoiceKind(
      req.invoiceNo,
      req.invoiceKind,
    );
    const checkCodeClean = req.checkCode?.trim() || '';
    if (requiresCheckCode && !/^[0-9A-Za-z]{6}$/.test(checkCodeClean)) {
      throw new Error('8 位传统普通发票查验须填写 6 位校验码后 6 位（CheckCode），请补全后再发起在线验真。');
    }

    const bodyObj: Record<string, string> = {
      InvoiceKind: kindCode,
      InvoiceNo: req.invoiceNo,
      InvoiceDate: req.issueDate,
      Amount: isAllDigital ? req.amountIncTaxYuan : req.amountExTaxYuan,
    };
    const invoiceCodeClean = req.invoiceCode?.trim() || '';
    if (invoiceCodeClean && !isAllDigital) {
      bodyObj.InvoiceCode = invoiceCodeClean;
    }
    if (checkCodeClean) {
      bodyObj.CheckCode = checkCodeClean;
    }
    const payload = JSON.stringify(bodyObj);
    const timestamp = Math.floor(Date.now() / 1000);
    const signed = buildTencentTc3Headers({
      secretId: this.creds.secretId,
      secretKey: this.creds.secretKey,
      region: this.creds.region || TENCENT_DEFAULT_REGION,
      payload,
      timestamp,
    });

    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: signed.headers,
      body: payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    assertRedirectBlocked(res, 'tencent_cloud');
    if (!res.ok) {
      return {
        channel: 'tencent_cloud',
        state: 'error',
        summary: `腾讯云接口请求失败（HTTP ${res.status}），请检查网络或 API Key 权限`,
      };
    }
    const json = await res.json();
    return parseTencentVerifyResponse(json, req);
  }
}

export function createVerifierProvider(creds: VerifierCredentialsFile): InvoiceVerifierProvider {
  if (creds.mode === 'tencent_cloud' && creds.tencentSecretId && creds.tencentSecretKey) {
    return new TencentCloudVerifierProvider({
      secretId: creds.tencentSecretId,
      secretKey: creds.tencentSecretKey,
      ...(creds.tencentRegion ? { region: creds.tencentRegion } : {}),
    });
  }
  return new DisabledVerifierProvider();
}

// === Persistence: append-only sanitized verification receipts (ZERO credentials!) ===

function computeReceiptSha256(payload: {
  documentId: string;
  invoiceNo: string | null;
  channel: VerifyChannel;
  state: RecordedVerifyState;
  verifiedBy: string;
  verifiedAt: string;
  summary: string;
}): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

function persistVerificationOutcome(
  handle: BookHandle,
  params: {
    documentId: string;
    invoiceNo: string | null;
    channel: VerifyChannel;
    state: RecordedVerifyState;
    verifiedBy: string;
    summary: string;
    note?: string | null;
    auditEvent: string;
    actorId: string;
    allowOverrideTerminal?: boolean;
  },
): VerificationReceiptRecord {
  const verifiedAt = new Date().toISOString();
  const receiptId = `vrf_${randomUUID().slice(0, 12)}`;
  let finalSummary = params.summary;
  let receiptSha256 = '';
  let terminalPreserved = false;

  // Never fabricate verified_external on error; map cancelled/red_flushed/mismatch to failed.
  const docVerificationStatus =
    params.state === 'valid'
      ? 'verified_external'
      : params.state === 'error'
        ? 'unverified'
        : 'failed';

  withWriteTransaction(handle.db, () => {
    const curRow = handle.db
      .prepare(`SELECT COALESCE(verify_state, 'unverified') AS verify_state FROM documents WHERE id = ?`)
      .get(params.documentId) as { verify_state: string } | undefined;
    const curState = curRow?.verify_state ?? 'unverified';
    const isTerminal = isInvoiceBlockedByVerification(curState);

    if (isTerminal && !params.allowOverrideTerminal) {
      terminalPreserved = true;
      const curLabel = VERIFY_STATE_CN[curState as VerifyState] ?? curState;
      finalSummary = `${params.summary}（已保留终态「${curLabel}」拦截，未覆盖当前阻断状态；如需解除请走人工「官网查验辅助」复核）`;
    } else if (isTerminal && params.allowOverrideTerminal && curState !== params.state) {
      const curLabel = VERIFY_STATE_CN[curState as VerifyState] ?? curState;
      finalSummary = `${params.summary}（人工显式解除/变更终态：原「${curLabel}」）`;
    }

    receiptSha256 = computeReceiptSha256({
      documentId: params.documentId,
      invoiceNo: params.invoiceNo,
      channel: params.channel,
      state: params.state,
      verifiedBy: params.verifiedBy,
      verifiedAt,
      summary: finalSummary,
    });

    handle.db
      .prepare(
        `INSERT INTO invoice_verification_receipts (
           id, book_id, document_id, invoice_no, channel, state,
           verified_by, verified_at, summary, receipt_sha256, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receiptId,
        handle.bookId,
        params.documentId,
        params.invoiceNo,
        params.channel,
        params.state,
        params.verifiedBy,
        verifiedAt,
        finalSummary,
        receiptSha256,
        verifiedAt,
      );

    if (!terminalPreserved) {
      handle.db
        .prepare(
          `UPDATE documents
           SET verification_status = ?,
               verify_state = ?,
               verify_channel = ?,
               verify_by = ?,
               verify_at = ?,
               verify_note = ?,
               verify_receipt_hash = ?
           WHERE id = ?`,
        )
        .run(
          docVerificationStatus,
          params.state,
          params.channel,
          params.verifiedBy,
          verifiedAt,
          params.note ?? finalSummary,
          receiptSha256,
          params.documentId,
        );
    }

    writeAuditLog(handle, {
      eventType: params.auditEvent,
      actorKind: 'human',
      actorId: params.actorId,
      targetType: 'document',
      targetId: params.documentId,
      detail: {
        invoiceNo: params.invoiceNo,
        channel: params.channel,
        state: params.state,
        previousState: curState,
        terminalPreserved,
        receiptId,
        receiptSha256,
      },
    });
  });

  return {
    id: receiptId,
    documentId: params.documentId,
    invoiceNo: params.invoiceNo,
    channel: params.channel,
    state: params.state,
    verifiedBy: params.verifiedBy,
    verifiedAt,
    summary: finalSummary,
    receiptSha256,
    createdAt: verifiedAt,
    ...(terminalPreserved ? { terminalPreserved: true } : {}),
  };
}

function getVerifiableDocument(handle: BookHandle, documentId: string): {
  id: string;
  invoiceNo: string | null;
  invoiceKind: string | null;
  issueDate: string | null;
  totalExTaxCents: bigint;
  totalTaxCents: bigint;
  totalIncTaxCents: bigint;
  buyerName: string | null;
  buyerTaxId: string | null;
  sellerTaxId: string | null;
  status: string;
  dedupNamespace: string;
  verifyState: string;
} {
  const row = handle.db
    .prepare(
      `SELECT id, invoice_no, invoice_kind, issue_date,
              COALESCE(total_ex_tax_cents, 0) AS total_ex_tax_cents,
              COALESCE(total_tax_cents, 0) AS total_tax_cents,
              COALESCE(total_inc_tax_cents, 0) AS total_inc_tax_cents,
              buyer_name, buyer_tax_id, seller_tax_id, status, dedup_namespace,
              COALESCE(verify_state, 'unverified') AS verify_state
       FROM documents WHERE id = ?`,
    )
    .get(documentId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error(`未找到发票记录：${documentId}`);
  }
  if (
    row.status === 'exception' ||
    row.dedup_namespace === 'parse_exception' ||
    row.dedup_namespace === 'conflict_exception'
  ) {
    throw new Error(`异常/坏票隔离记录（${String(row.invoice_no ?? documentId)}）无法进行发票查验`);
  }
  return {
    id: String(row.id),
    invoiceNo: (row.invoice_no as string | null) ?? null,
    invoiceKind: (row.invoice_kind as string | null) ?? null,
    issueDate: (row.issue_date as string | null) ?? null,
    totalExTaxCents: row.total_ex_tax_cents as bigint,
    totalTaxCents: row.total_tax_cents as bigint,
    totalIncTaxCents: row.total_inc_tax_cents as bigint,
    buyerName: (row.buyer_name as string | null) ?? null,
    buyerTaxId: (row.buyer_tax_id as string | null) ?? null,
    sellerTaxId: (row.seller_tax_id as string | null) ?? null,
    status: String(row.status),
    dedupNamespace: String(row.dedup_namespace ?? ''),
    verifyState: String(row.verify_state ?? 'unverified'),
  };
}

/**
 * Mode A (0-yuan official portal helper): Human records the outcome after manually checking
 * `https://inv-veri.chinatax.gov.cn/` in their browser.
 */
export function recordManualOfficialVerificationHuman(
  handle: BookHandle,
  params: {
    documentId: string;
    state: 'valid' | 'cancelled' | 'red_flushed' | 'mismatch';
    note?: string;
  },
  confirmation: HumanConfirmationToken,
): VerificationReceiptRecord {
  assertHumanConfirmation(confirmation);
  if (
    params.state !== 'valid' &&
    params.state !== 'cancelled' &&
    params.state !== 'red_flushed' &&
    params.state !== 'mismatch'
  ) {
    throw new Error(`不支持的人工核验状态：${String(params.state)}`);
  }
  const doc = getVerifiableDocument(handle, params.documentId);
  const label = VERIFY_STATE_CN[params.state];
  const noteClean = params.note?.trim() || '';
  const summary = `税局官网人工核对：${doc.invoiceNo ?? doc.id} → ${label}${noteClean ? `（备注：${noteClean}）` : ''}`;
  return persistVerificationOutcome(handle, {
    documentId: doc.id,
    invoiceNo: doc.invoiceNo,
    channel: 'manual_official',
    state: params.state,
    verifiedBy: confirmation.actorId,
    summary,
    note: noteClean || label,
    auditEvent: 'invoice_manual_verification_recorded',
    actorId: confirmation.actorId,
    allowOverrideTerminal: true, // Explicit human action only
  });
}

/**
 * Mode B (BYO-Key cloud): Executes HTTPS call against allowlisted cloud verifier provider.
 * Always scrubs secrets from error/summary text, never fakes `verified` on failure, and
 * NEVER overwrites terminal `cancelled` / `red_flushed` blocking states!
 */
export async function verifyInvoiceOnlineHuman(
  handle: BookHandle,
  params: { documentId: string; invoiceCode?: string; checkCode?: string },
  confirmation: HumanConfirmationToken,
  options?: { fetchFn?: typeof fetch },
): Promise<VerificationReceiptRecord> {
  assertHumanConfirmation(confirmation);
  const creds = loadVerifierCredentials(handle.dataDir);
  if (creds.mode === 'disabled' || !isVerifierConfigured(creds)) {
    throw new Error(
      '尚未启用在线查验通道（当前为离线默认零外发模式）。请先点右上角「查验通道设置」配置自己的云厂商 Key，或点「官网查验辅助」进行 0 元人工核对。',
    );
  }
  const doc = getVerifiableDocument(handle, params.documentId);
  if (!doc.invoiceNo || !doc.issueDate) {
    throw new Error(`该票据缺少发票号码或开票日期，无法发起在线验真`);
  }
  if (isInvoiceBlockedByVerification(doc.verifyState)) {
    const label = doc.verifyState === 'cancelled' ? '已作废' : '已红冲';
    throw new Error(
      `该发票已处于终态「${label}」拦截，禁止在线复验覆盖；如需解除请通过「官网查验辅助」由人工显式复核并留痕。`,
    );
  }

  const provider = createVerifierProvider(creds);
  const req: InvoiceVerifyRequest = {
    documentId: doc.id,
    invoiceNo: doc.invoiceNo,
    invoiceCode: params.invoiceCode?.trim() || null,
    invoiceKind: doc.invoiceKind,
    issueDate: doc.issueDate,
    amountExTaxYuan: formatCentsToYuan(doc.totalExTaxCents),
    amountIncTaxYuan: formatCentsToYuan(doc.totalIncTaxCents),
    totalTaxYuan: formatCentsToYuan(doc.totalTaxCents),
    checkCode: params.checkCode?.trim() || null,
    buyerName: doc.buyerName,
    buyerTaxId: doc.buyerTaxId,
    sellerTaxId: doc.sellerTaxId,
  };

  let outcome: InvoiceVerifyResult;
  try {
    outcome = await provider.verify(req, options?.fetchFn);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    outcome = {
      channel: creds.mode,
      state: 'error',
      summary: `在线验真调用失败：${scrubSecrets(rawMsg, creds)}`,
    };
  }

  const sanitizedSummary = scrubSecrets(outcome.summary, creds);
  return persistVerificationOutcome(handle, {
    documentId: doc.id,
    invoiceNo: doc.invoiceNo,
    channel: outcome.channel,
    state: outcome.state,
    verifiedBy: confirmation.actorId,
    summary: sanitizedSummary,
    note: sanitizedSummary,
    auditEvent: 'invoice_online_verification_recorded',
    actorId: confirmation.actorId,
    allowOverrideTerminal: false, // Defense-in-depth: even on race, online verify never clears terminal block!
  });
}

export function listVerificationReceipts(
  handle: BookHandle,
  documentId?: string,
): VerificationReceiptRecord[] {
  const rows = documentId
    ? (handle.db
        .prepare(
          `SELECT * FROM invoice_verification_receipts WHERE document_id = ? ORDER BY verified_at DESC, created_at DESC`,
        )
        .all(documentId) as Array<Record<string, unknown>>)
    : (handle.db
        .prepare(`SELECT * FROM invoice_verification_receipts ORDER BY verified_at DESC, created_at DESC`)
        .all() as Array<Record<string, unknown>>);
  return rows.map((r) => ({
    id: String(r.id),
    documentId: String(r.document_id),
    invoiceNo: (r.invoice_no as string | null) ?? null,
    channel: String(r.channel) as VerifyChannel,
    state: String(r.state) as RecordedVerifyState,
    verifiedBy: String(r.verified_by),
    verifiedAt: String(r.verified_at),
    summary: String(r.summary),
    receiptSha256: String(r.receipt_sha256),
    createdAt: String(r.created_at),
  }));
}
