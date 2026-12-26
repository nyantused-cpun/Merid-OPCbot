/**
 * Deterministic China 2026 VAT Rules Engine.
 *
 * Scope strictly limited to:
 *   - Small-scale taxpayer (小规模纳税人)
 *   - Domestic ordinary taxable service (境内普通服务)
 *   - CNY currency
 *   - Tax obligation date within 2026-01-01 .. 2027-12-31
 *
 * Legal basis (reference only, NOT formal tax advice):
 *   - 《中华人民共和国增值税法》第 9–13、23、28 条及实施条例
 *   - 财政部 税务总局 2026 年第 10 号公告
 *   - 国家税务总局 2026 年第 4 号公告 / 第 2 号公告
 *
 * Out-of-scope, out-of-window, or incomplete inputs MUST return
 * status = 'unsupported_requires_manual_review' — NEVER silently fall back to 3%
 * or emit pseudo-authoritative numbers.
 */

import { computeTaxFromExTax, formatCentsToYuan } from './money.js';

export type TaxpayerType = 'small_scale' | 'general';
export type FilingCycle = 'monthly' | 'quarterly';
export type TransactionScope =
  | 'domestic_ordinary_service'
  | 'real_estate_sale_or_lease'
  | 'land_use_right_transfer'
  | 'cross_border'
  | 'margin_scheme'
  | 'per_occurrence'
  | 'goods_or_embedded_software'
  | 'other';

export interface PolicyRuleVersion {
  id: string;
  title: string;
  effectiveFrom: string; // inclusive YYYY-MM-DD
  effectiveTo: string; // inclusive YYYY-MM-DD
  monthlyThresholdExTaxCents: bigint;
  quarterlyThresholdExTaxCents: bigint;
  statutoryRateBps: bigint; // 3% = 300 bps
  reducedRateBps: bigint; // 1% = 100 bps (temporary reduction)
  citations: string[];
}

export const POLICY_VERSIONS: readonly PolicyRuleVersion[] = [
  {
    id: 'CN-VAT-2026-SS-V1',
    title: '2026-2027 小规模纳税人起征点免税与 3% 减按 1% 限期减征规则',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2027-12-31',
    monthlyThresholdExTaxCents: 10_000_000n, // ¥100,000.00 (ex-tax)
    quarterlyThresholdExTaxCents: 30_000_000n, // ¥300,000.00 (ex-tax)
    statutoryRateBps: 300n, // 3%
    reducedRateBps: 100n, // 1%
    citations: [
      '《中华人民共和国增值税法》第9–13、23、28条及实施条例',
      '财政部 税务总局 2026 年第 10 号公告',
      '国家税务总局 2026 年第 4 号公告、第 2 号公告',
    ],
  },
];

export const GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS = 500_000_000n; // ¥5,000,000.00

export interface VatTransactionInput {
  id: string;
  label: string;
  /** Ex-tax sales amount in CNY cents (bigint). */
  amountExTaxCents: bigint;
  /** Tax obligation date (纳税义务发生日), YYYY-MM-DD. NEVER collection date or CRM stage! */
  taxObligationDate: string;
  /** Whether a special VAT invoice (专票) is issued / planned for this transaction. */
  isSpecialInvoice: boolean;
  /** Whether invoice has not yet been issued (未开票交易). Still counts toward threshold! */
  isUninvoiced?: boolean;
  /** Whether the taxpayer explicitly waives small-scale threshold exemption for this transaction. */
  waiveExemption?: boolean;
  /**
   * Whether the taxpayer explicitly waives the temporary 3%->1% reduction for this transaction.
   * Note: waiving exemption does NOT force waiving the 1% reduction!
   */
  waiveReduction?: boolean;
  /** Scope of this specific transaction. */
  transactionScope: TransactionScope;
}

export interface VatCalculationInput {
  taxpayerType: TaxpayerType;
  filingCycle: FilingCycle;
  currency: string;
  /** Tax period label, e.g. "2026-Q1" or "2026-03". */
  taxPeriod: string;
  /**
   * All domestic ordinary transactions in this tax period whose tax obligation has occurred
   * (including uninvoiced transactions AND special-invoice transactions).
   */
  transactions: VatTransactionInput[];
}

export interface VatLineOutcome {
  id: string;
  label: string;
  amountExTaxCents: string;
  taxCents: string;
  amountIncTaxCents: string;
  treatment: 'exempt_below_threshold' | 'taxable_reduced_1pct' | 'taxable_statutory_3pct';
  appliedRateBps: string;
  isSpecialInvoice: boolean;
  isUninvoiced: boolean;
  waiveExemption: boolean;
  waiveReduction: boolean;
  reason: string;
}

export type VatCalculationResult =
  | {
      status: 'supported_estimate';
      policyVersionId: string;
      taxPeriod: string;
      filingCycle: FilingCycle;
      thresholdExTaxCents: string;
      totalPeriodExTaxCents: string;
      isBelowThreshold: boolean;
      totalTaxCents: string;
      totalIncTaxCents: string;
      lines: VatLineOutcome[];
      citations: string[];
      warnings: string[];
      disclaimer: string;
    }
  | {
      status: 'unsupported_requires_manual_review';
      reasonCode:
        | 'GENERAL_TAXPAYER_NOT_SUPPORTED'
        | 'UNSUPPORTED_CURRENCY'
        | 'UNSUPPORTED_TRANSACTION_SCOPE'
        | 'INVALID_OR_MISSING_OBLIGATION_DATE'
        | 'INVALID_TAX_PERIOD'
        | 'TRANSACTION_PERIOD_MISMATCH'
        | 'POLICY_DATE_OUT_OF_WINDOW'
        | 'INVALID_AMOUNT'
        | 'MIXED_POLICY_VERSIONS'
        | 'EMPTY_TRANSACTIONS';
      reason: string;
      disclaimer: string;
    };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const COMPLIANCE_DISCLAIMER =
  '本结果仅为 2026 小规模纳税人境内普通服务场景的确定性估算辅助，不构成税务申报、法定代账或正式税务意见；开票、免税/减征放弃及申报请以官方电子税务局规则或持牌专业人员复核为准。';

export function isValidIsoDate(d: string): boolean {
  if (!ISO_DATE_RE.test(d)) return false;
  const parsed = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === d;
}

const QUARTERLY_PERIOD_RE = /^(\d{4})-Q([1-4])$/;
const MONTHLY_PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function parseTaxPeriodRange(
  taxPeriod: string,
  filingCycle: FilingCycle,
): { startDate: string; endDate: string } | null {
  if (typeof taxPeriod !== 'string') return null;
  const trimmed = taxPeriod.trim();
  if (filingCycle === 'quarterly') {
    const m = QUARTERLY_PERIOD_RE.exec(trimmed);
    if (!m) return null;
    const year = Number(m[1]);
    const quarter = Number(m[2]);
    const startMonth = (quarter - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
    return {
      startDate: `${m[1]}-${String(startMonth).padStart(2, '0')}-01`,
      endDate: `${m[1]}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  const m = MONTHLY_PERIOD_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    startDate: `${m[1]}-${m[2]}-01`,
    endDate: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function lookupPolicyVersion(taxObligationDate: string): PolicyRuleVersion | null {
  for (const p of POLICY_VERSIONS) {
    if (taxObligationDate >= p.effectiveFrom && taxObligationDate <= p.effectiveTo) {
      return p;
    }
  }
  return null;
}

/**
 * Computes deterministic 2026 small-scale VAT estimate for domestic ordinary services.
 * Strictly compares total period ex-tax sales < threshold (strictly less than!).
 * Never falls back silently to 3% outside effective window.
 */
export function calculateSmallScaleVat2026(input: VatCalculationInput): VatCalculationResult {
  if (input.taxpayerType !== 'small_scale') {
    return {
      status: 'unsupported_requires_manual_review',
      reasonCode: 'GENERAL_TAXPAYER_NOT_SUPPORTED',
      reason:
        '首版不支持一般纳税人自动算税（不按 CRM 合同类目硬映射 6%/13%，也不自动计算进项抵扣）；请人工判断税目或交由专业人员复核。',
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  if (input.currency !== 'CNY') {
    return {
      status: 'unsupported_requires_manual_review',
      reasonCode: 'UNSUPPORTED_CURRENCY',
      reason: `首版仅支持 CNY 境内普通服务，不支持币种 ${input.currency}。`,
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  if (!input.transactions.length) {
    return {
      status: 'unsupported_requires_manual_review',
      reasonCode: 'EMPTY_TRANSACTIONS',
      reason: '缺少纳税义务发生日对应的当期交易数据，无法判断是否达到起征点。',
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  const periodRange = parseTaxPeriodRange(input.taxPeriod, input.filingCycle);
  if (!periodRange) {
    return {
      status: 'unsupported_requires_manual_review',
      reasonCode: 'INVALID_TAX_PERIOD',
      reason: `所属期 "${input.taxPeriod}" 与申报周期 ${input.filingCycle} 格式不匹配（季度须为 YYYY-Q1~Q4，月度须为 YYYY-01~12）。`,
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  let matchedPolicy: PolicyRuleVersion | null = null;
  let totalExTaxCents = 0n;

  for (const tx of input.transactions) {
    if (tx.transactionScope !== 'domestic_ordinary_service') {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'UNSUPPORTED_TRANSACTION_SCOPE',
        reason: `交易 ${tx.id} 属于不支持的场景（${tx.transactionScope}）；首版仅覆盖小规模纳税人境内普通服务，不覆盖不动产、土地使用权、跨境、差额计税、按次或货物/嵌入式软件。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }

    if (typeof tx.amountExTaxCents !== 'bigint' || tx.amountExTaxCents < 0n) {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'INVALID_AMOUNT',
        reason: `交易 ${tx.id} 不含税金额非法（须为非负 bigint 分）。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }

    if (!tx.taxObligationDate || !isValidIsoDate(tx.taxObligationDate)) {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'INVALID_OR_MISSING_OBLIGATION_DATE',
        reason: `交易 ${tx.id} 缺少合法的纳税义务发生日（YYYY-MM-DD）；不可用收款日、系统日期或合同阶段替代。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }

    if (tx.taxObligationDate < periodRange.startDate || tx.taxObligationDate > periodRange.endDate) {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'TRANSACTION_PERIOD_MISMATCH',
        reason: `交易 ${tx.id} 纳税义务发生日 ${tx.taxObligationDate} 不在所填所属期 ${input.taxPeriod}（${periodRange.startDate} 至 ${periodRange.endDate}）内；严禁把不同所属期的交易合并估算。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }

    const policy = lookupPolicyVersion(tx.taxObligationDate);
    if (!policy) {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'POLICY_DATE_OUT_OF_WINDOW',
        reason: `交易 ${tx.id} 纳税义务发生日 ${tx.taxObligationDate} 超出已内置政策有效期（2026-01-01 至 2027-12-31）；系统拒绝默默回退为 3% 或沿用旧起征点，请人工确认最新政策。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }

    if (matchedPolicy && matchedPolicy.id !== policy.id) {
      return {
        status: 'unsupported_requires_manual_review',
        reasonCode: 'MIXED_POLICY_VERSIONS',
        reason: `当期交易跨越不同政策版本（${matchedPolicy.id} vs ${policy.id}），请拆分所属期或人工复核。`,
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }
    matchedPolicy = policy;
    totalExTaxCents += tx.amountExTaxCents;
  }

  const policy = matchedPolicy!;
  const thresholdCents =
    input.filingCycle === 'monthly'
      ? policy.monthlyThresholdExTaxCents
      : policy.quarterlyThresholdExTaxCents;

  // STRICT "<": strictly below threshold is exempt; exactly reaching threshold is taxable in full!
  const isBelowThreshold = totalExTaxCents < thresholdCents;

  const warnings: string[] = [];
  if (!isBelowThreshold) {
    warnings.push(
      `当期不含税销售额合计 ¥${formatCentsToYuan(totalExTaxCents)} 已${totalExTaxCents === thresholdCents ? '恰好达到' : '超过'}起征点 ¥${formatCentsToYuan(thresholdCents)}，须全额按适用税制计税（不是仅对超额部分计税）。`,
    );
  }
  warnings.push('本引擎不替代 500 万一般纳税人登记门槛核对，亦不将开票面值等同于纳税申报销售额。');

  const lines: VatLineOutcome[] = [];
  let totalTaxCents = 0n;

  for (const tx of input.transactions) {
    const waiveExemption = tx.waiveExemption === true || tx.isSpecialInvoice;
    const waiveReduction = tx.waiveReduction === true;
    const isUninvoiced = tx.isUninvoiced === true;

    if (isBelowThreshold && !waiveExemption) {
      lines.push({
        id: tx.id,
        label: tx.label,
        amountExTaxCents: formatCentsToYuan(tx.amountExTaxCents),
        taxCents: '0.00',
        amountIncTaxCents: formatCentsToYuan(tx.amountExTaxCents),
        treatment: 'exempt_below_threshold',
        appliedRateBps: '0',
        isSpecialInvoice: tx.isSpecialInvoice,
        isUninvoiced,
        waiveExemption: false,
        waiveReduction,
        reason: `当期不含税销售额（含未开票与专票）低于起征点 ¥${formatCentsToYuan(thresholdCents)}，且本笔未放弃免税。`,
      });
      continue;
    }

    // Taxable branch: 3% reduced to 1% unless user explicitly waives the temporary reduction.
    // Crucial: waiving exemption (e.g., issuing a special invoice) does NOT force waiving the 1% reduction!
    const rateBps = waiveReduction ? policy.statutoryRateBps : policy.reducedRateBps;
    const split = computeTaxFromExTax(tx.amountExTaxCents, rateBps);
    totalTaxCents += split.taxCents;

    const reasonParts: string[] = [];
    if (!isBelowThreshold) {
      reasonParts.push(
        `当期不含税销售额 ¥${formatCentsToYuan(totalExTaxCents)} 已达到/超过起征点 ¥${formatCentsToYuan(thresholdCents)}，全额计税`,
      );
    } else if (tx.isSpecialInvoice) {
      reasonParts.push(
        '当期虽未达起征点，但本笔开具专票放弃免税，仅本笔计税（其余符合条件交易仍可免税）',
      );
    } else {
      reasonParts.push('本笔已主动放弃免税');
    }

    reasonParts.push(
      waiveReduction
        ? '已明确选择放弃 1% 减征，按法定 3% 征收率估算'
        : '适用 3% 征收率减按 1% 限期减征估算（专票亦可适用 1%，放弃免税不等于必须放弃减税）',
    );

    lines.push({
      id: tx.id,
      label: tx.label,
      amountExTaxCents: formatCentsToYuan(split.exTaxCents),
      taxCents: formatCentsToYuan(split.taxCents),
      amountIncTaxCents: formatCentsToYuan(split.incTaxCents),
      treatment: waiveReduction ? 'taxable_statutory_3pct' : 'taxable_reduced_1pct',
      appliedRateBps: rateBps.toString(),
      isSpecialInvoice: tx.isSpecialInvoice,
      isUninvoiced,
      waiveExemption,
      waiveReduction,
      reason: reasonParts.join('；'),
    });
  }

  return {
    status: 'supported_estimate',
    policyVersionId: policy.id,
    taxPeriod: input.taxPeriod,
    filingCycle: input.filingCycle,
    thresholdExTaxCents: formatCentsToYuan(thresholdCents),
    totalPeriodExTaxCents: formatCentsToYuan(totalExTaxCents),
    isBelowThreshold,
    totalTaxCents: formatCentsToYuan(totalTaxCents),
    totalIncTaxCents: formatCentsToYuan(totalExTaxCents + totalTaxCents),
    lines,
    citations: [...policy.citations],
    warnings,
    disclaimer: COMPLIANCE_DISCLAIMER,
  };
}

export interface TaxPeriodSalesRecord {
  taxPeriod: string; // e.g. "2026-01" or "2026-Q1"
  periodKind: FilingCycle;
  verifiedTaxableSalesExTaxCents: bigint;
  excludedOccasionalSalesCents: bigint;
  isAmended: boolean;
  isVerified: boolean;
}

export interface GeneralTaxpayerThresholdAssessment {
  status: 'below_or_equal_threshold' | 'exceeded_registration_review_required' | 'insufficient_data_warning_only';
  rollingWindowCount: number;
  maxWindowCount: number;
  netRollingSalesExTaxCents: string;
  excludedOccasionalTotalCents: string;
  thresholdExTaxCents: string;
  hasAmendedPeriods: boolean;
  autoMutatedTaxpayerType: false;
  warnings: string[];
  disclaimer: string;
}

/**
 * Assesses the 5,000,000 CNY general taxpayer registration threshold using verified,
 * tax-period-keyed taxable sales (NOT invoiced face value!).
 * Strictly EXCEEDS (>) 5,000,000.00 triggers review; equal to 5,000,000.00 does NOT.
 * NEVER mutates taxpayer_type automatically.
 */
export function assessGeneralTaxpayerThreshold(
  periodKind: FilingCycle,
  records: TaxPeriodSalesRecord[],
): GeneralTaxpayerThresholdAssessment {
  const maxWindow = periodKind === 'monthly' ? 12 : 4;
  const baseWarnings: string[] = [];

  if (records.length === 0) {
    return {
      status: 'insufficient_data_warning_only',
      rollingWindowCount: 0,
      maxWindowCount: maxWindow,
      netRollingSalesExTaxCents: '0.00',
      excludedOccasionalTotalCents: '0.00',
      thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
      hasAmendedPeriods: false,
      autoMutatedTaxpayerType: false,
      warnings: [
        '缺少按所属期核对的应征增值税销售额数据（不可用开票面值替代）；仅作提醒，绝不自动切换一般纳税人身份。',
      ],
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  // Sort chronologically and take latest up to 12 months / 4 quarters (including zero-sales periods)
  const sorted = [...records].sort((a, b) => a.taxPeriod.localeCompare(b.taxPeriod));
  const window = sorted.slice(-maxWindow);
  const allVerified = window.every((r) => r.isVerified);
  const hasAmendedPeriods = window.some((r) => r.isAmended);

  let gross = 0n;
  let excluded = 0n;
  for (const r of window) {
    if (r.periodKind !== periodKind) {
      return {
        status: 'insufficient_data_warning_only',
        rollingWindowCount: window.length,
        maxWindowCount: maxWindow,
        netRollingSalesExTaxCents: '0.00',
        excludedOccasionalTotalCents: '0.00',
        thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
        hasAmendedPeriods,
        autoMutatedTaxpayerType: false,
        warnings: ['所属期口径不一致（月度与季度混用），请人工核对后再评估 500 万门槛。'],
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }
    gross += r.verifiedTaxableSalesExTaxCents;
    excluded += r.excludedOccasionalSalesCents;
  }

  const net = gross > excluded ? gross - excluded : 0n;

  if (!allVerified) {
    baseWarnings.push('存在未经人工核对的所属期数据，当前结果仅供参考，不触发自动身份变更。');
  }
  if (hasAmendedPeriods) {
    baseWarnings.push(
      '窗口内含更正/补报所属期；因正常超标与纳税评估/更正调整超标的办理期限与生效时点不同，请勿默认从下月起生效，须人工核对官方口径。',
    );
  }
  if (window.length < maxWindow) {
    baseWarnings.push(
      `当前仅提供 ${window.length}/${maxWindow} 个连续经营期（须含零销售期）；未满窗口但如已超过 ¥5,000,000.00 仍应及时核对登记义务。`,
    );
  }

  // Strictly GREATER THAN 5,000,000.00 triggers review! Equal to 5,000,000.00 does NOT.
  if (net > GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS) {
    if (!allVerified) {
      return {
        status: 'insufficient_data_warning_only',
        rollingWindowCount: window.length,
        maxWindowCount: maxWindow,
        netRollingSalesExTaxCents: formatCentsToYuan(net),
        excludedOccasionalTotalCents: formatCentsToYuan(excluded),
        thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
        hasAmendedPeriods,
        autoMutatedTaxpayerType: false,
        warnings: [
          ...baseWarnings,
          `未核对滚动净应税销售额 ¥${formatCentsToYuan(net)} 已超过 ¥5,000,000.00，请尽快核对申报表与排除项（如偶然销售无形资产、转让不动产）。`,
        ],
        disclaimer: COMPLIANCE_DISCLAIMER,
      };
    }
    return {
      status: 'exceeded_registration_review_required',
      rollingWindowCount: window.length,
      maxWindowCount: maxWindow,
      netRollingSalesExTaxCents: formatCentsToYuan(net),
      excludedOccasionalTotalCents: formatCentsToYuan(excluded),
      thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
      hasAmendedPeriods,
      autoMutatedTaxpayerType: false,
      warnings: [
        ...baseWarnings,
        `滚动应征增值税销售额 ¥${formatCentsToYuan(net)} 已超过 ¥5,000,000.00（已扣除排除项 ¥${formatCentsToYuan(excluded)}），通常触发一般纳税人登记核对义务（存在法定例外与不同办理期限；本软件绝不自动更改主体纳税人身份）。`,
      ],
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  if (!allVerified) {
    return {
      status: 'insufficient_data_warning_only',
      rollingWindowCount: window.length,
      maxWindowCount: maxWindow,
      netRollingSalesExTaxCents: formatCentsToYuan(net),
      excludedOccasionalTotalCents: formatCentsToYuan(excluded),
      thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
      hasAmendedPeriods,
      autoMutatedTaxpayerType: false,
      warnings: baseWarnings,
      disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }

  return {
    status: 'below_or_equal_threshold',
    rollingWindowCount: window.length,
    maxWindowCount: maxWindow,
    netRollingSalesExTaxCents: formatCentsToYuan(net),
    excludedOccasionalTotalCents: formatCentsToYuan(excluded),
    thresholdExTaxCents: formatCentsToYuan(GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS),
    hasAmendedPeriods,
    autoMutatedTaxpayerType: false,
    warnings: [
      ...baseWarnings,
      net === GENERAL_TAXPAYER_THRESHOLD_EX_TAX_CENTS
        ? '滚动应征增值税销售额恰好等于 ¥5,000,000.00，未超过门槛（严格大于 ¥5,000,000.00 才通常触发登记义务）。'
        : '滚动应征增值税销售额未超过 ¥5,000,000.00。',
    ],
    disclaimer: COMPLIANCE_DISCLAIMER,
  };
}
