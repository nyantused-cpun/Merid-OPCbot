/**
 * Modular stdio MCP server (JSON-RPC 2.0) for Merid-OPCbot.
 *
 * Supports `--modules=crm,contract,expense,erp` to filter exposed tools by module.
 *
 * Security isolation invariants:
 *   - stdio ONLY (no HTTP server inside MCP process).
 *   - Exposes ONLY read, advisory, draft creation, controlled-import-ID e-invoice ingest,
 *     and local handover export tools.
 *   - STRICTLY FORBIDS exposing:
 *       * ledger_post_draft / postDraftEntryHuman
 *       * ledger_close_period
 *       * ledger_reverse_entry
 *       * settlement_allocate
 *       * void_draft_human
 *       * expense_reimburse_batch / expense_void_batch
 *       * archive_generate_official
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
import {
  addPartyTimelineNote,
  createCustomer,
  getCustomerProfitSummary,
  listCustomers,
  type LockablePartyField,
  type PartyStage,
  updateCustomerField,
} from './crm.js';
import { createContractWithMilestones, listContracts } from './contracts.js';
import { createExpenseBatchDraft, listInvoices } from './expense.js';
import {
  appendTraceChange,
  listInteractionTraces,
  recordInteractionTrace,
  type TraceChangeInput,
  type TraceChangeStatus,
  type TraceModuleName,
} from './traces.js';
import { ingestEInvoiceByImportId } from './einvoice-xml.js';
import { scanWhitelistedInboxDir } from './mail-intake.js';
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

export type McpModuleName = 'crm' | 'contract' | 'expense' | 'erp' | 'trace';
export const ALL_MCP_MODULES: readonly McpModuleName[] = ['crm', 'contract', 'expense', 'erp', 'trace'];

export interface McpToolDefinition {
  name: string;
  module: McpModuleName;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Authoritative list of MCP tools exposed to AI / external stdio clients.
 * Posting, closing, reversing, allocating, voiding, reimbursing, and arbitrary paths are NOT here.
 */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  // === CRM module ===
  {
    name: 'crm_list_customers',
    module: 'crm',
    description: '查询 CRM 客户台账及单客户净利摘要（合同总额/已确认收入/已收款/已报销费用/净利）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'crm_create_customer_draft',
    module: 'crm',
    description: '新建 CRM 客户档案（自动按名称/别名/税号查重，AI 写入标记 source=ai）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        aliases: { type: 'array', items: { type: 'string' } },
        tax_id: { type: 'string' },
        taxpayer_type: { type: 'string', enum: ['small_scale', 'general', 'unknown'] },
        stage: { type: 'string', enum: ['lead', 'active', 'won', 'paused', 'archived'] },
        contact_name: { type: 'string' },
        contact_phone: { type: 'string' },
        contact_email: { type: 'string' },
        invoice_title: { type: 'string' },
        notes: { type: 'string' },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'crm_update_customer_field',
    module: 'crm',
    description: '提议更新客户单个字段（严格尊重 human > doc > ai 人工确权锁；AI 写异值只记冲突绝不静默覆盖）。',
    inputSchema: {
      type: 'object',
      properties: {
        party_id: { type: 'string' },
        field_name: {
          type: 'string',
          enum: [
            'name', 'tax_id', 'taxpayer_type', 'stage', 'contact_name', 'contact_title',
            'contact_phone', 'contact_email', 'invoice_title', 'bank_name', 'bank_account', 'notes',
          ],
        },
        value: { type: 'string' },
        reason: { type: 'string' },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['party_id', 'field_name', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'crm_add_timeline_note',
    module: 'crm',
    description: '向客户沟通时间线追加 AI 梳理纪要（source=ai）。',
    inputSchema: {
      type: 'object',
      properties: {
        party_id: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['party_id', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'crm_get_customer_profit',
    module: 'crm',
    description: '查询指定客户的实时净利汇总。',
    inputSchema: {
      type: 'object',
      properties: { party_id: { type: 'string' } },
      required: ['party_id'],
      additionalProperties: false,
    },
  },

  // === Contract / Legal (CLO) / IP module ===
  {
    name: 'contract_list',
    module: 'contract',
    description: '查询合同台账与里程碑/法务/知产风险摘要。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'contract_create_draft',
    module: 'contract',
    description: '新建合同草稿（status=draft，可选附多期里程碑与原文，绝不自动签约或改原文）。',
    inputSchema: {
      type: 'object',
      properties: {
        party_id: { type: 'string' },
        title: { type: 'string' },
        contract_no: { type: 'string' },
        contract_amount_yuan: { type: 'string' },
        raw_text: { type: 'string' },
        notes: { type: 'string' },
        milestones: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              amount_yuan: { type: 'string' },
              due_date: { type: 'string' },
              recognition_rule: { type: 'string' },
              evidence_required: { type: 'string' },
            },
            required: ['title', 'amount_yuan'],
            additionalProperties: false,
          },
        },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['party_id', 'title', 'contract_amount_yuan'],
      additionalProperties: false,
    },
  },
  {
    name: 'legal_review_contract',
    module: 'contract',
    description: '对合同原文进行风险自查提示（带原文位置与未覆盖说明；不自动改合同、不用绿灯宣称可签）。',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        contract_text: { type: 'string' },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['contract_id', 'contract_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'ip_check_contract_background_ip',
    module: 'contract',
    description: '识别合同背景知识产权风险并输出软著/商标材料自查清单（不自动删注释或拼页）。',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        contract_text: { type: 'string' },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['contract_id', 'contract_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'ip_get_checklists',
    module: 'contract',
    description: '返回软著登记材料自查清单与商标核对清单（非官方查重）。',
    inputSchema: {
      type: 'object',
      properties: {
        business_description: { type: 'string' },
      },
      additionalProperties: false,
    },
  },

  // === Expense / Invoice Pool module ===
  {
    name: 'expense_list_invoices',
    module: 'expense',
    description: '查询发票池列表（含购买方抬头不符预警、重复状态、纸质票标注与所属费用包）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'einvoice_ingest_controlled',
    module: 'expense',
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
    name: 'expense_scan_inbox_dir',
    module: 'expense',
    description: '安全扫描用户在「公司档案」或 CLI 配置的唯一白名单收票文件夹（仅允许其内部相对子目录，严禁绝对路径或 .. / 符号链接越界）。',
    inputSchema: {
      type: 'object',
      properties: {
        sub_dir: { type: 'string', description: '可选：白名单收票目录内的相对子目录名' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'expense_create_batch_draft',
    module: 'expense',
    description: '勾选票据关联客户/项目生成费用包草稿（draft；绝不能标记已报销或过账）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        document_ids: { type: 'array', items: { type: 'string' } },
        party_id: { type: 'string' },
        contract_id: { type: 'string' },
        expense_category: { type: 'string' },
        note: { type: 'string' },
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['title', 'document_ids'],
      additionalProperties: false,
    },
  },

  // === ERP / Tax / Handover module ===
  {
    name: 'tax_advise_invoice',
    module: 'erp',
    description: '基于 2026 中国增值税确定性规则估算小规模纳税人境内普通服务并生成开票要素清单。',
    inputSchema: {
      type: 'object',
      properties: {
        buyer_name: { type: 'string' },
        item_name_suggestion: { type: 'string' },
        taxpayer_type: { type: 'string', enum: ['small_scale', 'general'] },
        filing_cycle: { type: 'string', enum: ['monthly', 'quarterly'] },
        currency: { type: 'string' },
        tax_period: {
          type: 'string',
          description: '纳税所属期：季度申报填 YYYY-Qn（如 2026-Q1），月度申报填 YYYY-MM（如 2026-03）',
        },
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
    module: 'erp',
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
    name: 'ledger_create_draft',
    module: 'erp',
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
        trace_id: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
      },
      required: ['period', 'entry_date', 'description', 'source_type', 'source_id', 'source_event', 'lines'],
      additionalProperties: false,
    },
  },
  {
    name: 'ledger_get_summary',
    module: 'erp',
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
    module: 'erp',
    description: '检查按规则应入账但尚未过账的履约/回单/异常票据，并列出待人工确认草稿的完整科目与金额明细（未履约合同仅提示不报缺账）。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'export_handover_pack',
    module: 'erp',
    description: '在本地安全目录生成防 CSV 公式注入的 Excel 兼容账表、Markdown 汇总与原件清单（不外发）。',
    inputSchema: {
      type: 'object',
      properties: {
        out_dir_name: { type: 'string' },
      },
      additionalProperties: false,
    },
  },

  // === Trace (Human-AI Understanding Comparison) module ===
  {
    name: 'trace_record_interaction',
    module: 'trace',
    description: '追加一条「用户原话 → AI 理解 → 各模块改动明细」人机理解对照轨迹（仅本机存储、零外发）。',
    inputSchema: {
      type: 'object',
      properties: {
        source_agent: { type: 'string' },
        user_prompt: { type: 'string' },
        ai_understanding: { type: 'string' },
        module_changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              module_name: { type: 'string', enum: ['CRM', '合同', '发票池', 'ERP'] },
              target_type: { type: 'string' },
              target_id: { type: 'string' },
              action_label: { type: 'string' },
              before_value: { type: 'string' },
              after_value: { type: 'string' },
              status: { type: 'string', enum: ['已写入', '待老板确认'] },
            },
            required: ['module_name', 'target_type', 'target_id', 'action_label', 'status'],
            additionalProperties: false,
          },
        },
      },
      required: ['user_prompt', 'ai_understanding'],
      additionalProperties: false,
    },
  },
  {
    name: 'trace_list_interactions',
    module: 'trace',
    description: '只读查询近期人机理解对照轨迹（用于回溯核对理解偏差）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
];

export function parseModulesFlag(raw?: string): Set<McpModuleName> {
  if (!raw || raw.trim() === '' || raw.trim() === 'all') {
    return new Set(ALL_MCP_MODULES);
  }
  const set = new Set<McpModuleName>();
  for (const part of raw.split(',')) {
    const m = part.trim().toLowerCase() as McpModuleName;
    if (!ALL_MCP_MODULES.includes(m)) {
      throw new Error(`invalid MCP module "${part.trim()}"; allowed: ${ALL_MCP_MODULES.join(', ')}`);
    }
    set.add(m);
  }
  if (set.size === 0) throw new Error('at least one MCP module must be enabled');
  return set;
}

export function getToolsForModules(modules?: Iterable<McpModuleName>): McpToolDefinition[] {
  if (!modules) return [...MCP_TOOLS];
  const allowed = new Set(modules);
  return MCP_TOOLS.filter((t) => allowed.has(t.module));
}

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

function optionalStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  if (!(key in obj) || obj[key] === undefined) return undefined;
  const val = obj[key];
  if (!Array.isArray(val) || !val.every((x) => typeof x === 'string')) {
    throw new Error(`parameter "${key}" must be an array of strings`);
  }
  return val as string[];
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
  enabledModules?: Set<McpModuleName>,
): unknown {
  const args = requireObject(rawArgs ?? {}, 'arguments');

  // Hard defense-in-depth rejection of forbidden privilege/path/credential parameters on EVERY tool
  for (const forbidden of [
    'confirmed_by',
    'confirmedBy',
    'file_path',
    'filePath',
    'repo_path',
    'repoPath',
    'verifier_credentials',
    'secret_id',
    'secretId',
    'secret_key',
    'secretKey',
    'tencentSecretId',
    'tencentSecretKey',
    'aliyunAppCode',
    'tencent_secret_id',
    'tencent_secret_key',
    'aliyun_app_code',
    'app_code',
    'appCode',
    'verification_status',
    'verify_state',
  ]) {
    if (forbidden in args) {
      throw new Error(`forbidden parameter "${forbidden}" rejected by MCP isolation boundary`);
    }
  }

  const def = MCP_TOOLS.find((t) => t.name === name);
  if (!def) {
    throw new Error(`unknown or forbidden MCP tool: ${name}`);
  }
  if (enabledModules && !enabledModules.has(def.module)) {
    throw new Error(`MCP tool "${name}" belongs to disabled module "${def.module}"`);
  }

  switch (name) {
    case 'crm_list_customers':
      assertAllowedKeys(args, [], name);
      return listCustomers(handle);
    case 'crm_create_customer_draft': {
      assertAllowedKeys(
        args,
        ['name', 'aliases', 'tax_id', 'taxpayer_type', 'stage', 'contact_name', 'contact_phone', 'contact_email', 'invoice_title', 'notes', 'trace_id', 'user_prompt', 'ai_understanding'],
        name,
      );
      const aliases = optionalStringArray(args, 'aliases');
      const custName = requireString(args, 'name');
      const id = createCustomer(handle, {
        name: custName,
        ...(aliases ? { aliases } : {}),
        taxId: optionalString(args, 'tax_id') ?? null,
        taxpayerType: (optionalString(args, 'taxpayer_type') as 'small_scale' | 'general' | 'unknown') ?? 'unknown',
        stage: (optionalString(args, 'stage') as PartyStage) ?? 'lead',
        contactName: optionalString(args, 'contact_name') ?? null,
        contactPhone: optionalString(args, 'contact_phone') ?? null,
        contactEmail: optionalString(args, 'contact_email') ?? null,
        invoiceTitle: optionalString(args, 'invoice_title') ?? null,
        notes: optionalString(args, 'notes') ?? null,
        source: 'ai',
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: 'CRM', targetType: 'party', targetId: id,
        actionLabel: '新建客户档案', beforeValue: null, afterValue: custName, status: '已写入',
      });
      return { partyId: id, source: 'ai', ...(tid ? { traceId: tid } : {}), notice: '已创建客户草稿（source=ai），可在本地活表查看与人工确权锁定。' };
    }
    case 'crm_update_customer_field': {
      assertAllowedKeys(args, ['party_id', 'field_name', 'value', 'reason', 'trace_id', 'user_prompt', 'ai_understanding'], name);
      const reason = optionalString(args, 'reason');
      const out = updateCustomerField(handle, {
        partyId: requireString(args, 'party_id'),
        fieldName: requireString(args, 'field_name') as LockablePartyField,
        value: requireString(args, 'value', true),
        source: 'ai',
        ...(reason ? { reason } : {}),
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: 'CRM', targetType: 'party', targetId: out.partyId,
        actionLabel: `提议更新客户字段 ${out.fieldName}`,
        beforeValue: out.currentValue,
        afterValue: out.proposedValue,
        status: out.relation === 'conflict' ? '待老板确认' : '已写入',
      });
      return { ...out, ...(tid ? { traceId: tid } : {}) };
    }
    case 'crm_add_timeline_note': {
      assertAllowedKeys(args, ['party_id', 'summary'], name);
      const id = addPartyTimelineNote(handle, {
        partyId: requireString(args, 'party_id'),
        summary: requireString(args, 'summary'),
        source: 'ai',
      });
      return { timelineId: id };
    }
    case 'crm_get_customer_profit':
      assertAllowedKeys(args, ['party_id'], name);
      return getCustomerProfitSummary(handle, requireString(args, 'party_id'));

    case 'contract_list':
      assertAllowedKeys(args, [], name);
      return listContracts(handle);
    case 'contract_create_draft': {
      assertAllowedKeys(args, ['party_id', 'title', 'contract_no', 'contract_amount_yuan', 'raw_text', 'notes', 'milestones', 'trace_id', 'user_prompt', 'ai_understanding'], name);
      const contractNo = optionalString(args, 'contract_no');
      const rawText = optionalString(args, 'raw_text');
      const notes = optionalString(args, 'notes');
      const title = requireString(args, 'title');
      const amtYuan = requireString(args, 'contract_amount_yuan');
      const rawMs = args.milestones === undefined ? undefined : requireArray(args, 'milestones');
      const milestones = rawMs?.map((m, idx) => {
        const o = requireObject(m, `milestones[${idx}]`);
        assertAllowedKeys(o, ['title', 'amount_yuan', 'due_date', 'recognition_rule', 'evidence_required'], `milestones[${idx}]`);
        const dueDate = optionalString(o, 'due_date');
        return {
          seqNo: idx + 1,
          title: requireString(o, 'title'),
          amountCents: parseYuanToCents(requireString(o, 'amount_yuan')),
          ...(dueDate ? { dueDate } : {}),
          recognitionRule: optionalString(o, 'recognition_rule') ?? '双方确认交付验收后记收入',
          evidenceRequired: optionalString(o, 'evidence_required') ?? '验收确认记录',
        };
      });
      const id = createContractWithMilestones(handle, {
        partyId: requireString(args, 'party_id'),
        title,
        ...(contractNo ? { contractNo } : {}),
        contractAmountCents: parseYuanToCents(amtYuan),
        status: 'draft',
        ...(rawText ? { rawText } : {}),
        ...(notes ? { notes } : {}),
        ...(milestones ? { milestones } : {}),
        actorKind: 'mcp_tool',
        actorId: 'mcp_stdio',
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: '合同', targetType: 'contract', targetId: id,
        actionLabel: '新建合同草稿', beforeValue: null, afterValue: `${title}（¥${amtYuan}）`, status: '待老板确认',
      });
      return { contractId: id, status: 'draft', ...(tid ? { traceId: tid } : {}) };
    }
    case 'legal_review_contract': {
      assertAllowedKeys(args, ['contract_id', 'contract_text', 'trace_id', 'user_prompt', 'ai_understanding'], name);
      const cid = requireString(args, 'contract_id');
      const out = legalReviewContract(handle, {
        contractId: cid,
        contractText: requireString(args, 'contract_text', true),
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: '合同', targetType: 'contract', targetId: cid,
        actionLabel: '法务风险自查', beforeValue: null, afterValue: `发现 ${out.findings.length} 处提醒（${out.status}）`, status: '已写入',
      });
      return { ...out, ...(tid ? { traceId: tid } : {}) };
    }
    case 'ip_check_contract_background_ip': {
      assertAllowedKeys(args, ['contract_id', 'contract_text', 'trace_id', 'user_prompt', 'ai_understanding'], name);
      const cid = requireString(args, 'contract_id');
      const out = ipCheckContractBackgroundIp(handle, {
        contractId: cid,
        contractText: requireString(args, 'contract_text', true),
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: '合同', targetType: 'contract', targetId: cid,
        actionLabel: '知产背景 IP 自查', beforeValue: null, afterValue: `发现 ${out.findings.length} 处提醒（${out.status}）`, status: '已写入',
      });
      return { ...out, ...(tid ? { traceId: tid } : {}) };
    }
    case 'ip_get_checklists':
      assertAllowedKeys(args, ['business_description'], name);
      return {
        softCopyrightChecklist: generateSoftCopyrightChecklist(),
        trademarkChecklist: generateTrademarkChecklist(optionalString(args, 'business_description')),
      };

    case 'expense_list_invoices':
      assertAllowedKeys(args, [], name);
      return listInvoices(handle);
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
    case 'expense_scan_inbox_dir': {
      assertAllowedKeys(args, ['sub_dir'], name);
      const subDir = optionalString(args, 'sub_dir');
      return scanWhitelistedInboxDir(handle, subDir);
    }
    case 'expense_create_batch_draft': {
      assertAllowedKeys(args, ['title', 'document_ids', 'party_id', 'contract_id', 'expense_category', 'note', 'trace_id', 'user_prompt', 'ai_understanding'], name);
      const docIds = requireArray(args, 'document_ids').map((x, i) => {
        if (typeof x !== 'string') throw new Error(`document_ids[${i}] must be a string`);
        return x;
      });
      const title = requireString(args, 'title');
      const partyId = optionalString(args, 'party_id') ?? null;
      const contractId = optionalString(args, 'contract_id') ?? null;
      const expenseCategory = optionalString(args, 'expense_category');
      const note = optionalString(args, 'note');
      const created = createExpenseBatchDraft(handle, {
        title,
        documentIds: docIds,
        partyId,
        contractId,
        ...(expenseCategory ? { expenseCategory } : {}),
        ...(note ? { note } : {}),
        actorKind: 'mcp_tool',
        actorId: 'mcp_stdio',
      });
      const tid = maybeLinkTrace(handle, args, {
        moduleName: '发票池', targetType: 'expense_batch', targetId: created.batchId,
        actionLabel: '打包待报销费用包', beforeValue: `${docIds.length} 张未归属发票`,
        afterValue: `${title}（¥${created.totalIncTaxYuan}）`, status: '待老板确认',
      });
      return {
        ...created,
        ...(tid ? { traceId: tid } : {}),
        status: 'draft',
        notice: '费用包草稿已生成；须由用户在本地网页人工点击「确认算公司支出」，AI 无权报销或过账。',
      };
    }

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
                'id', 'label', 'amount_ex_tax_yuan', 'tax_obligation_date', 'is_special_invoice',
                'is_uninvoiced', 'waive_exemption', 'waive_reduction', 'transaction_scope',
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
    case 'ledger_create_draft': {
      assertAllowedKeys(
        args,
        [
          'period', 'entry_date', 'description', 'source_type', 'source_id', 'source_event',
          'party_id', 'contract_id', 'milestone_id', 'document_id', 'lines',
          'trace_id', 'user_prompt', 'ai_understanding',
        ],
        name,
      );
      const rawLines = requireArray(args, 'lines');
      const desc = requireString(args, 'description');
      const res = createDraftEntry(handle, {
        period: requireString(args, 'period'),
        entryDate: requireString(args, 'entry_date'),
        description: desc,
        sourceType: requireString(args, 'source_type'),
        sourceId: requireString(args, 'source_id'),
        sourceEvent: requireString(args, 'source_event'),
        partyId: optionalString(args, 'party_id') ?? null,
        contractId: optionalString(args, 'contract_id') ?? null,
        milestoneId: optionalString(args, 'milestone_id') ?? null,
        documentId: optionalString(args, 'document_id') ?? null,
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
      const tid = maybeLinkTrace(handle, args, {
        moduleName: 'ERP', targetType: 'journal_entry', targetId: res.entryId,
        actionLabel: '新建待确认记账单', beforeValue: null, afterValue: desc, status: '待老板确认',
      });
      return {
        entryId: res.entryId,
        status: res.status,
        draftVersion: res.draftVersion.toString(),
        lineIds: res.lineIds,
        idempotentReplay: res.idempotentReplay,
        ...(tid ? { traceId: tid } : {}),
        notice: '草稿已创建；AI/MCP 无权过账，须由用户在本地网页或 CLI 人工入口核对后确认记账。',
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
      return exportLocalHandoverPack(handle, {
        ...(outDirName !== undefined ? { outDirName } : {}),
        actorKind: 'mcp_tool',
        actorId: 'mcp_stdio',
      });
    }
    case 'trace_record_interaction': {
      assertAllowedKeys(args, ['source_agent', 'user_prompt', 'ai_understanding', 'module_changes'], name);
      const rawChanges = args.module_changes === undefined ? [] : requireArray(args, 'module_changes');
      const moduleChanges: TraceChangeInput[] = rawChanges.map((c, idx) => {
        const o = requireObject(c, `module_changes[${idx}]`);
        assertAllowedKeys(
          o,
          ['module_name', 'target_type', 'target_id', 'action_label', 'before_value', 'after_value', 'status'],
          `module_changes[${idx}]`,
        );
        return {
          moduleName: requireEnum(o, 'module_name', ['CRM', '合同', '发票池', 'ERP'] as const) as TraceModuleName,
          targetType: requireString(o, 'target_type'),
          targetId: requireString(o, 'target_id'),
          actionLabel: requireString(o, 'action_label'),
          beforeValue: optionalString(o, 'before_value') ?? null,
          afterValue: optionalString(o, 'after_value') ?? null,
          status: requireEnum(o, 'status', ['已写入', '待老板确认'] as const) as TraceChangeStatus,
        };
      });
      const sourceAgent = optionalString(args, 'source_agent');
      return recordInteractionTrace(handle, {
        ...(sourceAgent ? { sourceAgent } : {}),
        userPrompt: requireString(args, 'user_prompt'),
        aiUnderstanding: requireString(args, 'ai_understanding'),
        moduleChanges,
      });
    }
    case 'trace_list_interactions': {
      assertAllowedKeys(args, ['limit'], name);
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 50;
      return { traces: listInteractionTraces(handle, { limit }) };
    }
    default:
      throw new Error(`unknown or forbidden MCP tool: ${name}`);
  }
}

function maybeLinkTrace(
  handle: BookHandle,
  args: Record<string, unknown>,
  change: TraceChangeInput,
): string | null {
  const traceId = optionalString(args, 'trace_id');
  const userPrompt = optionalString(args, 'user_prompt');
  const aiUnderstanding = optionalString(args, 'ai_understanding');
  return appendTraceChange(handle, {
    ...(traceId ? { traceId } : {}),
    ...(userPrompt ? { userPrompt } : {}),
    ...(aiUnderstanding ? { aiUnderstanding } : {}),
    sourceAgent: 'mcp_stdio',
    change,
  });
}

export function startMcpStdioServer(dataDir: string, modules?: Iterable<McpModuleName>): void {
  const handle = openBook(dataDir);
  seedDefaultAccounts(handle);
  const enabledSet = modules ? new Set(modules) : new Set(ALL_MCP_MODULES);
  const exposedTools = getToolsForModules(enabledSet).map(({ module: _m, ...rest }) => rest);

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
            serverInfo: {
              name: 'merid-opcbot-stdio',
              version: '0.2.0',
              modules: [...enabledSet],
            },
          },
        });
        return;
      }
      if (req.method === 'notifications/initialized') {
        return;
      }
      if (req.method === 'ping') {
        send({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      if (req.method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: exposedTools } });
        return;
      }
      if (req.method === 'tools/call') {
        const toolName = String(req.params?.name ?? '');
        const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
        const out = handleMcpToolCall(handle, toolName, toolArgs, enabledSet);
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

// Direct CLI entrypoint when executed via `node dist/src/mcp-stdio.js [dataDir] [--modules=...]`
const isDirectRun =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop() ?? '');
if (isDirectRun) {
  const args = process.argv.slice(2);
  const modArg = args.find((a) => a.startsWith('--modules='))?.slice('--modules='.length);
  const dir = args.find((a) => !a.startsWith('--')) ?? './data';
  startMcpStdioServer(dir, parseModulesFlag(modArg));
}
