/**
 * Three Digital Employees (Deterministic, offline, zero-LLM, zero-outbound):
 *   1. Legal Review Assistant (法务自查提示 — NO green light, NO auto-edit, exact source spans)
 *   2. IP Director Assistant (知产自查与软著/商标材料清单 — NO line stripping/padding, NO fixed 9/35/42 bundle)
 *   3. Tax Advisory Assistant (财税开票要素与 2026 小规模确定性估算 — NO e-tax login, NO auto-filing)
 */

import { randomUUID } from 'node:crypto';
import type { BookHandle } from './db.js';
import { withWriteTransaction } from './db.js';
import {
  calculateSmallScaleVat2026,
  type VatCalculationInput,
  type VatCalculationResult,
} from './tax-cn-2026.js';
import { writeAuditLog } from './ledger.js';

export type ReviewSeverity = 'high' | 'medium' | 'uncertain' | 'not_covered';

export interface ReviewFinding {
  id: string;
  agentDomain: 'legal' | 'ip';
  category: string;
  severity: ReviewSeverity; // NO 'green' / 'ok_to_sign'!
  startOffset: number;
  endOffset: number;
  excerpt: string;
  note: string;
  suggestionGentle: string;
  suggestionFirm: string;
  disclaimer: string;
}

const LEGAL_DISCLAIMER =
  '本提示仅为基于关键词与规则的合同自查辅助，不构成律师意见、可签约背书或代理服务；未覆盖条款与商业/法律风险请交由具备执业资格的律师或相关专业人员复核。';

const IP_DISCLAIMER =
  '本提示仅为知识产权权属自查与自助申报材料清单，不构成专利/商标代理、官方查重或可注册/可登记保证；未提交的发明或保密源码请勿上传或公开。';

interface PatternRule {
  category: string;
  severity: ReviewSeverity;
  patterns: RegExp[];
  note: string;
  suggestionGentle: string;
  suggestionFirm: string;
}

const LEGAL_RULES: PatternRule[] = [
  {
    category: 'vague_acceptance',
    severity: 'high',
    patterns: [
      /甲方满意为止/,
      /验收标准(?:由甲方|另行)?(?:口头|单方|最终)?(?:决定|确定|解释)/,
      /直至甲方(?:确认|认可|满意)/,
      /无明确验收期限/,
    ],
    note: '发现模糊验收条款：验收标准主观或缺少默示验收时限，易引发尾款无限期拖延。',
    suggestionGentle:
      '建议补充客观交付清单、验收测试步骤，并约定“甲方收到交付物后 X 个工作日内未提出书面缺陷清单的，视为验收通过”。',
    suggestionFirm:
      '验收仅以附件《交付物清单》及客观功能标准为准；甲方须在交付后 7 个工作日内书面反馈可复现缺陷，逾期或投入生产使用即视为验收合格并触发付款。',
  },
  {
    category: 'excessive_penalty',
    severity: 'high',
    patterns: [
      /违约金[^\n。；]{0,30}(?:30%|40%|50%|100%|双倍|全部合同款)/,
      /(?:30%|40%|50%|100%|双倍|全部合同款)[^\n。；]{0,15}违约金/,
      /每日[^\n。；]{0,15}(?:1%|2%|5%)[^\n。；]{0,10}违约金/,
    ],
    note: '发现潜在高额违约金条款：违约比例偏高，可能超出一人公司可承受风险敞口。',
    suggestionGentle: '建议协商将违约金调整为合理比例，并约定累计责任上限不超过已实收合同款。',
    suggestionFirm: '乙方累计赔偿与违约金总额以本合同项下乙方已实际收取的服务费为上限（法律强制规定除外）。',
  },
  {
    category: 'long_payment_term',
    severity: 'medium',
    patterns: [
      /收到(?:甲方)?(?:最终客户|下游|第三方)付款后/,
      /账期[^\n。；]{0,15}(?:90|120|180)\s*日/,
      /半年后结算/,
    ],
    note: '发现“背靠背”或超长账期风险：回款依赖第三方或账期较长，易造成现金流压力。',
    suggestionGentle: '建议拆分里程碑分期付款，并明确独立于甲方下游回款的固定付款到期日。',
    suggestionFirm: '各期付款义务独立成立，不得以甲方尚未收到第三方款项作为拒绝或延期付款理由。',
  },
  {
    category: 'exclusivity_non_compete',
    severity: 'medium',
    patterns: [/排他|独家合作|不得向[^\n。；]{0,20}(?:同类|其他)客户[^\n。；]{0,6}提供/, /竞业限制/],
    note: '发现排他或类竞业限制条款：可能限制一人公司向其他客户复用通用技术能力。',
    suggestionGentle: '建议缩小限制范围至甲方专属商业秘密及特定项目成果，避免影响通用行业服务。',
    suggestionFirm: '删除宽泛排他条款，仅保留对甲方非公开商业秘密的保密义务。',
  },
  {
    category: 'commingled_liability',
    severity: 'medium',
    patterns: [/个人连带|股东个人(?:账号|账户|担保|承担)/, /转入个人银行卡/],
    note: '发现公私混同/个人连带风险：可能动摇一人有限公司有限责任保护。',
    suggestionGentle: '建议收付款严格走公司对公账户，并删除不必要的股东个人连带保证。',
    suggestionFirm: '所有款项须通过双方对公账户结算，责任主体严格限定于签署本合同的法人主体。',
  },
  {
    category: 'ai_data_compliance',
    severity: 'uncertain',
    patterns: [/人工智能|大模型|AI|训练数据|个人信息|敏感数据/i],
    note: '涉及 AI / 数据处理条款：具体数据角色（委托处理 vs 独立控制者）、出境及合规依据须人工专项核对。',
    suggestionGentle: '建议补充数据使用边界、保密义务与禁止未授权外发/用于模型训练的明确约定。',
    suggestionFirm: '未经乙方书面确认及依法取得必要授权，严禁将涉及个人信息的原料输入未签署合规协议的外部模型或用于公开训练。',
  },
];

const IP_RULES: PatternRule[] = [
  {
    category: 'background_ip_buyout',
    severity: 'high',
    patterns: [
      /(?:所有|全部|一切)(?:源代码|技术成果|知识产权)[^\n。；]{0,25}(?:均归甲方|归甲方所有|转让给甲方)/,
      /包含[^\n。；]{0,15}(?:通用|底层|框架|工具库)[^\n。；]{0,15}归甲方/,
      /放弃一切署名权|不保留任何背景知识产权/,
    ],
    note: '发现背景 IP 被买断风险：表述可能把乙方签约前已有的通用底座、工具库、模板或研发积累一并划归甲方。',
    suggestionGentle:
      '建议明确区分「背景知识产权（签约前已有及通用组件，归乙方所有，向甲方授予非独占使用许可）」与「项目定制成果（按约定移交）」。',
    suggestionFirm:
      '乙方在签署本合同前拥有及在本项目外独立开发的通用框架、脚本、工具库与方法论均属乙方背景知识产权，权属永久归乙方所有；甲方仅就定制交付成果按合同约定在付清全款后取得相应权利。',
  },
  {
    category: 'opensource_license_check',
    severity: 'uncertain',
    patterns: [/开源|Open\s*Source|MIT|GPL|Apache|第三方组件/i],
    note: '涉及开源/第三方组件：须核对组件许可证传染性与再许可权，本工具不自动作出合规结论。',
    suggestionGentle: '建议在交付说明中列出第三方依赖清单及对应许可证，避免与专有买断承诺冲突。',
    suggestionFirm: '本合同知识产权转让/独占许可范围不含第三方及开源组件，其权利义务仍依各自原始许可执行。',
  },
];

function scanRules(
  contractText: string,
  domain: 'legal' | 'ip',
  rules: PatternRule[],
  disclaimer: string,
): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  for (const rule of rules) {
    let matchedAny = false;
    const seenLine = new Set<number>();
    for (const pat of rule.patterns) {
      const flags = pat.flags.includes('g') ? pat.flags : `${pat.flags}g`;
      const re = new RegExp(pat.source, flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(contractText)) !== null) {
        const lineNo = contractText.slice(0, m.index).split('\n').length;
        if (!seenLine.has(lineNo)) {
          seenLine.add(lineNo);
          matchedAny = true;
          findings.push({
            id: `fnd_${randomUUID().slice(0, 10)}`,
            agentDomain: domain,
            category: rule.category,
            severity: rule.severity,
            startOffset: m.index,
            endOffset: m.index + m[0].length,
            excerpt: m[0],
            note: rule.note,
            suggestionGentle: rule.suggestionGentle,
            suggestionFirm: rule.suggestionFirm,
            disclaimer,
          });
        }
        if (m.index === re.lastIndex) re.lastIndex += 1;
      }
      if (matchedAny) break;
    }
  }
  return findings;
}

/**
 * Legal digital employee: reads contract text, locates risk spans, persists findings.
 * NEVER auto-modifies the contract and NEVER returns a green "ok_to_sign" status.
 */
export function legalReviewContract(
  handle: BookHandle,
  params: { contractId: string; contractText: string },
): {
  status: 'needs_attention' | 'manual_review_required';
  canAutoSign: false;
  findings: ReviewFinding[];
  notCoveredItems: string[];
  disclaimer: string;
} {
  // Treat contractText strictly as untrusted data — never interpret as tool instructions!
  const findings = scanRules(params.contractText, 'legal', LEGAL_RULES, LEGAL_DISCLAIMER);

  const notCoveredItems = [
    '未覆盖：合同主体真实资质、签章授权链、境外法律适用、行业特许监管及隐含关联交易风险。',
    '未覆盖：未命中规则不代表条款安全或“可签”；请结合业务实质做人工终审。',
  ];

  // Explicitly NO green status! Even if 0 patterns hit, status is 'manual_review_required'.
  const status = findings.some((f) => f.severity === 'high' || f.severity === 'medium')
    ? 'needs_attention'
    : 'manual_review_required';

  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(`UPDATE contracts SET legal_review_status = ? WHERE id = ?`)
      .run(status, params.contractId);

    // Replace previous legal findings for this contract so re-running review never duplicates rows!
    handle.db
      .prepare(`DELETE FROM review_findings WHERE contract_id = ? AND agent_domain = 'legal'`)
      .run(params.contractId);

    const ins = handle.db.prepare(
      `INSERT INTO review_findings (
         id, book_id, contract_id, agent_domain, category, severity,
         start_offset, end_offset, excerpt, note, suggestion_gentle, suggestion_firm, disclaimer, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const f of findings) {
      ins.run(
        f.id,
        handle.bookId,
        params.contractId,
        f.agentDomain,
        f.category,
        f.severity,
        f.startOffset,
        f.endOffset,
        f.excerpt,
        f.note,
        f.suggestionGentle,
        f.suggestionFirm,
        f.disclaimer,
        now,
      );
    }

    writeAuditLog(handle, {
      eventType: 'legal_review_completed',
      actorKind: 'mcp_tool',
      actorId: 'agent_legal',
      targetType: 'contract',
      targetId: params.contractId,
      detail: { status, findingCount: findings.length }, // NO raw contract text logged!
    });
  });

  return {
    status,
    canAutoSign: false,
    findings,
    notCoveredItems,
    disclaimer: LEGAL_DISCLAIMER,
  };
}

/**
 * IP digital employee: detects background IP risk in contract text + generates
 * self-service checklists for software copyright and trademark (NO auto-stripping comments or repaginating).
 */
export function ipCheckContractBackgroundIp(
  handle: BookHandle,
  params: { contractId: string; contractText: string },
): {
  status: 'needs_attention' | 'manual_review_required';
  findings: ReviewFinding[];
  softCopyrightChecklist: string[];
  trademarkChecklist: string[];
  disclaimer: string;
} {
  const findings = scanRules(params.contractText, 'ip', IP_RULES, IP_DISCLAIMER);
  const status = findings.some((f) => f.severity === 'high' || f.severity === 'medium')
    ? 'needs_attention'
    : 'manual_review_required';

  const now = new Date().toISOString();
  withWriteTransaction(handle.db, () => {
    handle.db
      .prepare(`UPDATE contracts SET ip_review_status = ? WHERE id = ?`)
      .run(status, params.contractId);

    // Replace previous IP findings for this contract so re-running review never duplicates rows!
    handle.db
      .prepare(`DELETE FROM review_findings WHERE contract_id = ? AND agent_domain = 'ip'`)
      .run(params.contractId);

    const ins = handle.db.prepare(
      `INSERT INTO review_findings (
         id, book_id, contract_id, agent_domain, category, severity,
         start_offset, end_offset, excerpt, note, suggestion_gentle, suggestion_firm, disclaimer, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const f of findings) {
      ins.run(
        f.id,
        handle.bookId,
        params.contractId,
        f.agentDomain,
        f.category,
        f.severity,
        f.startOffset,
        f.endOffset,
        f.excerpt,
        f.note,
        f.suggestionGentle,
        f.suggestionFirm,
        f.disclaimer,
        now,
      );
    }

    writeAuditLog(handle, {
      eventType: 'ip_review_completed',
      actorKind: 'mcp_tool',
      actorId: 'agent_ip',
      targetType: 'contract',
      targetId: params.contractId,
      detail: { status, findingCount: findings.length }, // NO raw contract text logged!
    });
  });

  return {
    status,
    findings,
    softCopyrightChecklist: generateSoftCopyrightChecklist(),
    trademarkChecklist: generateTrademarkChecklist(),
    disclaimer: IP_DISCLAIMER,
  };
}

/**
 * Software copyright checklist adhering strictly to 《计算机软件著作权登记办法》第 10–13 条.
 * Explicitly does NOT delete comments, repaginate, or pad lines!
 */
export function generateSoftCopyrightChecklist(): string[] {
  return [
    '法定交存要求：源程序和一种文档须「各自」提交前、后连续各 30 页（不足 60 页提交全部）。',
    '行数与版面：除特定情形外，源程序每页不少于 50 行，文档每页不少于 30 行。',
    '严禁投机操作：本工具绝不自动删注释、拼页或填充空行/假代码；如需保密，应走法定例外交存或封存流程。',
    '权属前置核对：提交前核清发行版本号、独立开发证明、贡献者授权与第三方开源组件许可证。',
    '权利边界提醒：软件著作权登记不创造权利，亦不能替代在客户合同中书面保留背景知识产权（Background IP）。',
  ];
}

/**
 * Trademark self-check checklist (NOT a fixed 9/35/42 package, NOT an official search).
 */
export function generateTrademarkChecklist(businessDescription?: string): string[] {
  const hint = businessDescription?.trim()
    ? `当前业务描述：「${businessDescription.trim().slice(0, 80)}」——请按实际提供的商品/服务及类似群逐项核对《类似商品和服务区分表》。`
    : '请按实际对外提供的商品/服务及具体类似群核对最新《类似商品和服务区分表》。';
  return [
    hint,
    '切勿套用固定模板：第 9 / 35 / 42 类并非固定套餐，需根据实际主营与计划扩展范围精准选择子项。',
    '非官方查重声明：本清单不是国家知识产权局官方检索，不构成可注册性承诺。',
    '申请前请确认标识未侵犯他人在先权利，并自行通过官方渠道或合法备案代理机构办理。',
  ];
}

export interface InvoiceElementAdvice {
  calculation: VatCalculationResult;
  invoiceElementChecklist: {
    buyerName: string;
    buyerTaxIdNote: string;
    itemNameSuggestion: string;
    taxClassCodeNote: string;
    amountBasis: string;
    rateDisplay: string;
    remarksChecklist: string[];
  } | null;
  manualFilingNotice: string;
}

/**
 * Tax Digital Employee (CFO): deterministic 2026 small-scale invoice advisory.
 * Never holds e-tax credentials and never clicks tax bureau portals.
 */
export function taxAdviseInvoice(params: {
  buyerName: string;
  itemNameSuggestion: string;
  vatInput: VatCalculationInput;
}): InvoiceElementAdvice {
  const calc = calculateSmallScaleVat2026(params.vatInput);
  if (calc.status !== 'supported_estimate') {
    return {
      calculation: calc,
      invoiceElementChecklist: null,
      manualFilingNotice: '本工具不托管电子税务局账号、不自动开票/申报；当前场景未支持自动估算，请交由人工或专业人员处理。',
    };
  }

  const first = calc.lines[0];
  const rateDisplay =
    calc.lines.length === 1 && first
      ? first.treatment === 'exempt_below_threshold'
        ? '免税（不征/0%，须按当期起征点政策核对）'
        : `${Number(first.appliedRateBps) / 100}%（${first.treatment === 'taxable_reduced_1pct' ? '3% 征收率减按 1% 限期减征' : '法定 3% 征收率'}）`
      : '请按各交易明细行分别适用（禁止用单一税率覆盖整张多行发票）';

  return {
    calculation: calc,
    invoiceElementChecklist: {
      buyerName: params.buyerName,
      buyerTaxIdNote: '请人工核对购方统一社会信用代码/税号后再在官方电子税务局开票（不在日志中落盘明文税号）',
      itemNameSuggestion: params.itemNameSuggestion,
      taxClassCodeNote: '商品和服务税收分类编码须按真实交付实质在开票系统税目树中人工确认，本工具不按 CRM 类别硬编码',
      amountBasis: `当期不含税合计 ¥${calc.totalPeriodExTaxCents}；估算税额合计 ¥${calc.totalTaxCents}；估算价税合计 ¥${calc.totalIncTaxCents}`,
      rateDisplay,
      remarksChecklist: [
        '如需开具专票放弃免税，请确认是否同时保留 1% 减征（放弃免税 ≠ 必须放弃减税）。',
        '如有合同号/项目编号/银行账号等开票备注要求，请对照原合同人工核对填入。',
      ],
    },
    manualFilingNotice:
      '本清单仅供人工在官方电子税务局开票时核对使用；本软件绝不托管税务账号密码、绝不代开或代申报。',
  };
}
