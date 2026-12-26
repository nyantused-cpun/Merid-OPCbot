/**
 * Minimal stdio MCP server (JSON-RPC 2.0) for Merid-OPCbot.
 *
 * Security isolation invariants:
 *   - stdio ONLY (no HTTP server).
 *   - Exposes ONLY read, advisory, draft creation, controlled-import-ID e-invoice ingest,
 *     and local handover CSV export tools.
 *   - STRICTLY FORBIDS exposing:
 *       * ledger_post_draft / postDraftEntryHuman
 *       * ledger_close_period
 *       * ledger_reverse_entry
 *       * settlement_allocate
 *       * ANY `confirmed_by` parameter
 *       * ANY arbitrary `file_path` / `repo_path` parameter
 *       * ANY auto-edit contract / auto-ticket / outbound network tool
 */

import readline from 'node:readline';
import { openBook, type BookHandle } from './db.js';
import {
  createDraftEntry,
  getFourNumbersSummary,
  ledgerCoverageCheck,
  seedDefaultAccounts,
} from './ledger.js';
import { ingestEInvoiceByImportId } from './einvoice-xml.js';
import {
  generateSoftCopyrightChecklist,
  generateTrademarkChecklist,
  ipCheckContractBackgroundIp,
  legalReviewContract,
  taxAdviseInvoice,
} from './agents.js';
import { assessGeneralTaxpayerThreshold, type FilingCycle, type TransactionScope } from './tax-cn-2026.js';
import { parseYuanToCents } from './money.js';
import { exportLocalHandoverPack } from './export.js';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Authoritative list of MCP tools exposed to AI / external stdio clients.
 * Posting, closing, reversing, allocating, and arbitrary path access are NOT in this list.
 */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'legal_review_contract',
    description: '对合同原文进行风险自查提示（带原文位置与未覆盖说明；不自动改合同、不用绿灯宣称可签）。',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        contract_text: { type: 'string' },
      },
      required: ['contract_id', 'contract_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'ip_check_contract_background_ip',
    description: '识别合同背景知识产权风险并输出软著/商标材料自查清单（不自动删注释或拼页）。',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        contract_text: { type: 'string' },
      },
      required: ['contract_id', 'contract_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'ip_get_checklists',
    description: '返回软著登记材料自查清单与商标核对清单（非官方查重）。',
    inputSchema: {
      type: 'object',
      properties: {
        business_description: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tax_advise_invoice',
    description: '基于 2026 中国增值税确定性规则估算小规模纳税人境内普通服务并生成开票要素清单。',
    inputSchema: {
      type: 'object',
      properties: {
        buyer_name: { type: 'string' },
        item_name_suggestion: { type: 'string' },
        taxpayer_type: { type: 'string', enum: ['small_scale', 'general'] },
        filing_cycle: { type: 'string', enum: ['monthly', 'quarterly'] },
        currency: { type: 'string' },
        tax_period: { type: 'string' },
        transactions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              amount_ex_tax_yuan: { type: 'string' },
              tax_obligation_date: { type: 'string' },
              is_special_invoice: { type: 'boolean' },
              is_uninvoiced: { type: 'boolean' },
              waive_exemption: { type: 'boolean' },
              waive_reduction: { type: 'boolean' },
              transaction_scope: { type: 'string' },
            },
            required: ['id', 'label', 'amount_ex_tax_yuan', 'tax_obligation_date', 'is_special_invoice', 'transaction_scope'],
            additionalProperties: false,
          },
        },
      },
      required: ['buyer_name', 'item_name_suggestion', 'taxpayer_type', 'filing_cycle', 'currency', 'tax_period', 'transactions'],
      additionalProperties: false,
    },
  },
  {
    name: 'tax_check_5m_threshold',
    description: '按经核对的所属期应税销售额滚动评估 500 万一般纳税人登记门槛（只提醒、不自动改身份）。',
    inputSchema: {
      type: 'object',
      properties: {
        period_kind: { type: 'string', enum: ['monthly', 'quarterly'] },
      },
      required: ['period_kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'einvoice_ingest_controlled',
    description: '仅按受控导入 ID 解析白名单数电票 XML（严禁传入任意 file_path 或 repo_path）。',
    inputSchema: {
      type: 'object',
      properties: {
        import_id: { type: 'string' },
        contract_id: { type: 'string' },
        milestone_id: { type: 'string' },
      },
      required: ['import_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'ledger_create_draft',
    description: '仅创建复式记账草稿（draft）；绝不能过账、不接受 confirmed_by 参数。',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string' },
        entry_date: { type: 'string' },
        description: { type: 'string' },
        source_type: { type: 'string' },
        source_id: { type: 'string' },
        source_event: { type: 'string' },
        party_id: { type: 'string' },
        contract_id: { type: 'string' },
        milestone_id: { type: 'string' },
        document_id: { type: 'string' },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              account_code: { type: 'string' },
              amount_yuan_signed: { type: 'string' },
              memo: { type: 'string' },
            },
            required: ['account_code', 'amount_yuan_signed'],
            additionalProperties: false,
          },
        },
      },
      required: ['period', 'entry_date', 'description', 'source_type', 'source_id', 'source_event', 'lines'],
      additionalProperties: false,
    },
  },
  {
    name: 'ledger_get_summary',
    description: '查询四数分离摘要（合同金额 / 剩余应收 / 已开票 / 已收款）。',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ledger_coverage_check',
    description: '检查按规则应入账但尚未过账的履约/回单/异常票据（未履约合同仅提示不报缺账）。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'export_handover_pack',
    description: '在本地安全目录生成防 CSV 公式注入的交接包与原件清单（不外发）。',
    inputSchema: {
      type: 'object',
      properties: {
        out_dir_name: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
];

function assertAllowedKeys(obj: Record<string, unknown>, allowed: readonly string[], context: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new Error(`invalid parameter "${key}" for ${context} (additionalProperties=false)`);
    }
  }
}

function requireObject(val: unknown, label: string): Record<string, unknown> {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) {
    throw new Error(`parameter "${label}" must be a JSON object`);
  }
  return val as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, key: string, allowEmpty = false): string {
  const val = obj[key];
  if (typeof val !== 'string') {
    throw new Error(`parameter "${key}" must be a string`);
  }
  if (!allowEmpty && val.trim().length === 0) {
    throw new Error(`parameter "${key}" must be a non-empty string`);
  }
  return val;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  if (!(key in obj) || obj[key] === undefined) return undefined;
  const val = obj[key];
  if (typeof val !== 'string') {
    throw new Error(`parameter "${key}" must be a string`);
  }
  return val;
}

function requireBoolean(obj: Record<string, unknown>, key: string): boolean {
  const val = obj[key];
  if (typeof val !== 'boolean') {
    throw new Error(`parameter "${key}" must be a boolean (string/number coercion forbidden)`);
  }
  return val;
}

function optionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in obj) || obj[key] === undefined) return undefined;
  const val = obj[key];
  if (typeof val !== 'boolean') {
    throw new Error(`parameter "${key}" must be a boolean (string/number coercion forbidden)`);
  }
  return val;
}

function requireEnum<T extends string>(obj: Record<string, unknown>, key: string, values: readonly T[]): T {
  const val = requireString(obj, key);
  if (!values.includes(val as T)) {
    throw new Error(`parameter "${key}" must be one of: ${values.join(', ')}`);
  }
  return val as T;
}

function requireArray(obj: Record<string, unknown>, key: string): unknown[] {
  const val = obj[key];
  if (!Array.isArray(val)) {
    throw new Error(`parameter "${key}" must be an array`);
  }
  return val;
}

export function handleMcpToolCall(
  handle: BookHandle,
  name: string,
  rawArgs: unknown,
): unknown {
  const args = requireObject(rawArgs ?? {}, 'arguments');

  // Hard defense-in-depth rejection of forbidden privilege/path parameters on EVERY tool
  for (const forbidden of ['confirmed_by', 'confirmedBy', 'file_path', 'filePath', 'repo_path', 'repoPath']) {
    if (forbidden in args) {
      throw new Error(`forbidden parameter "${forbidden}" rejected by MCP isolation boundary`);
    }
  }

  switch (name) {
    case 'legal_review_contract':
      assertAllowedKeys(args, ['contract_id', 'contract_text'], name);
      return legalReviewContract(handle, {
        contractId: requireString(args, 'contract_id'),
        contractText: requireString(args, 'contract_text', true),
      });
    case 'ip_check_contract_background_ip':
      assertAllowedKeys(args, ['contract_id', 'contract_text'], name);
      return ipCheckContractBackgroundIp(handle, {
        contractId: requireString(args, 'contract_id'),
        contractText: requireString(args, 'contract_text', true),
      });
    case 'ip_get_checklists':
      assertAllowedKeys(args, ['business_description'], name);
      return {
        softCopyrightChecklist: generateSoftCopyrightChecklist(),
        trademarkChecklist: generateTrademarkChecklist(optionalString(args, 'business_description')),
      };
    case 'tax_advise_invoice': {
      assertAllowedKeys(
        args,
        ['buyer_name', 'item_name_suggestion', 'taxpayer_type', 'filing_cycle', 'currency', 'tax_period', 'transactions'],
        name,
      );
      const txs = requireArray(args, 'transactions');
      return taxAdviseInvoice({
        buyerName: requireString(args, 'buyer_name'),
        itemNameSuggestion: requireString(args, 'item_name_suggestion'),
        vatInput: {
          taxpayerType: requireEnum(args, 'taxpayer_type', ['small_scale', 'general'] as const),
          filingCycle: requireEnum(args, 'filing_cycle', ['monthly', 'quarterly'] as const),
          currency: requireString(args, 'currency'),
          taxPeriod: requireString(args, 'tax_period'),
          transactions: txs.map((t, idx) => {
            const o = requireObject(t, `transactions[${idx}]`);
            assertAllowedKeys(
              o,
              [
                'id',
                'label',
                'amount_ex_tax_yuan',
                'tax_obligation_date',
                'is_special_invoice',
                'is_uninvoiced',
                'waive_exemption',
                'waive_reduction',
                'transaction_scope',
              ],
              `transactions[${idx}]`,
            );
            const isUninvoiced = optionalBoolean(o, 'is_uninvoiced');
            const waiveExemption = optionalBoolean(o, 'waive_exemption');
            const waiveReduction = optionalBoolean(o, 'waive_reduction');
            return {
              id: requireString(o, 'id'),
              label: requireString(o, 'label'),
              amountExTaxCents: parseYuanToCents(requireString(o, 'amount_ex_tax_yuan')),
              taxObligationDate: requireString(o, 'tax_obligation_date'),
              isSpecialInvoice: requireBoolean(o, 'is_special_invoice'),
              ...(isUninvoiced !== undefined ? { isUninvoiced } : {}),
              ...(waiveExemption !== undefined ? { waiveExemption } : {}),
              ...(waiveReduction !== undefined ? { waiveReduction } : {}),
              transactionScope: requireString(o, 'transaction_scope') as TransactionScope,
            };
          }),
        },
      });
    }
    case 'tax_check_5m_threshold': {
      assertAllowedKeys(args, ['period_kind'], name);
      const periodKind: FilingCycle = requireEnum(args, 'period_kind', ['monthly', 'quarterly'] as const);
      const rows = handle.db
        .prepare(
          `SELECT tax_period, period_kind, verified_taxable_sales_ex_tax_cents, excluded_occasional_sales_cents, is_amended, verified_by
           FROM tax_period_sales WHERE is_current = 1 AND period_kind = ? ORDER BY tax_period`,
        )
        .all(periodKind) as Array<{
        tax_period: string;
        period_kind: FilingCycle;
        verified_taxable_sales_ex_tax_cents: bigint;
        excluded_occasional_sales_cents: bigint;
        is_amended: bigint;
        verified_by: string | null;
      }>;
      return assessGeneralTaxpayerThreshold(
        periodKind,
        rows.map((r) => ({
          taxPeriod: r.tax_period,
          periodKind: r.period_kind,
          verifiedTaxableSalesExTaxCents: r.verified_taxable_sales_ex_tax_cents,
          excludedOccasionalSalesCents: r.excluded_occasional_sales_cents,
          isAmended: r.is_amended === 1n,
          isVerified: Boolean(r.verified_by && r.verified_by.trim().length > 0),
        })),
      );
    }
    case 'einvoice_ingest_controlled': {
      assertAllowedKeys(args, ['import_id', 'contract_id', 'milestone_id'], name);
      const contractId = optionalString(args, 'contract_id');
      const milestoneId = optionalString(args, 'milestone_id');
      return ingestEInvoiceByImportId(handle, {
        importId: requireString(args, 'import_id'),
        ...(contractId !== undefined ? { contractId } : {}),
        ...(milestoneId !== undefined ? { milestoneId } : {}),
        actorKind: 'mcp_tool',
        actorId: 'mcp_stdio',
      });
    }
    case 'ledger_create_draft': {
      assertAllowedKeys(
        args,
        [
          'period',
          'entry_date',
          'description',
          'source_type',
          'source_id',
          'source_event',
          'party_id',
          'contract_id',
          'milestone_id',
          'document_id',
          'lines',
        ],
        name,
      );
      const rawLines = requireArray(args, 'lines');
      const partyId = optionalString(args, 'party_id') ?? null;
      const contractId = optionalString(args, 'contract_id') ?? null;
      const milestoneId = optionalString(args, 'milestone_id') ?? null;
      const documentId = optionalString(args, 'document_id') ?? null;
      const res = createDraftEntry(handle, {
        period: requireString(args, 'period'),
        entryDate: requireString(args, 'entry_date'),
        description: requireString(args, 'description'),
        sourceType: requireString(args, 'source_type'),
        sourceId: requireString(args, 'source_id'),
        sourceEvent: requireString(args, 'source_event'),
        partyId,
        contractId,
        milestoneId,
        documentId,
        lines: rawLines.map((l, idx) => {
          const o = requireObject(l, `lines[${idx}]`);
          assertAllowedKeys(o, ['account_code', 'amount_yuan_signed', 'memo'], `lines[${idx}]`);
          const memo = optionalString(o, 'memo');
          return {
            accountCode: requireString(o, 'account_code'),
            amountCents: parseYuanToCents(requireString(o, 'amount_yuan_signed')),
            ...(memo !== undefined ? { memo } : {}),
          };
        }),
        actorKind: 'mcp_tool',
        actorId: 'mcp_stdio',
      });
      return {
        entryId: res.entryId,
        status: res.status,
        draftVersion: res.draftVersion.toString(),
        lineIds: res.lineIds,
        idempotentReplay: res.idempotentReplay,
        notice: '草稿已创建；AI/MCP 无权过账，须由用户在独立本地人工入口核对草稿版本后确认过账。',
      };
    }
    case 'ledger_get_summary': {
      assertAllowedKeys(args, ['contract_id'], name);
      const contractId = optionalString(args, 'contract_id');
      return getFourNumbersSummary(handle, contractId !== undefined ? { contractId } : undefined);
    }
    case 'ledger_coverage_check':
      assertAllowedKeys(args, [], name);
      return ledgerCoverageCheck(handle);
    case 'export_handover_pack': {
      assertAllowedKeys(args, ['out_dir_name'], name);
      const outDirName = optionalString(args, 'out_dir_name');
      return exportLocalHandoverPack(handle, outDirName !== undefined ? { outDirName } : undefined);
    }
    default:
      throw new Error(`unknown or forbidden MCP tool: ${name}`);
  }
}

export function startMcpStdioServer(dataDir: string): void {
  const handle = openBook(dataDir);
  seedDefaultAccounts(handle);

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj: unknown) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  rl.on('line', (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(trimmed) as typeof req;
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }

    const id = req.id ?? null;
    try {
      if (req.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'merid-opcbot-stdio', version: '0.1.0' },
          },
        });
        return;
      }
      if (req.method === 'notifications/initialized') {
        return;
      }
      if (req.method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
        return;
      }
      if (req.method === 'tools/call') {
        const toolName = String(req.params?.name ?? '');
        const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
        const out = handleMcpToolCall(handle, toolName, toolArgs);
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          },
        });
        return;
      }
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      });
    }
  });

  rl.on('close', () => {
    handle.close();
  });
}

// Direct CLI entrypoint when executed via `node dist/mcp-stdio.js [dataDir]`
const isDirectRun =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop() ?? '');
if (isDirectRun) {
  const dir = process.argv[2] ?? './data';
  startMcpStdioServer(dir);
}
