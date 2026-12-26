import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessGeneralTaxpayerThreshold,
  calculateSmallScaleVat2026,
  type VatCalculationResult,
} from '../src/tax-cn-2026.js';
import { parseYuanToCents } from '../src/money.js';

function expectSupported(r: VatCalculationResult) {
  assert.equal(r.status, 'supported_estimate');
  if (r.status !== 'supported_estimate') throw new Error('unreachable');
  return r;
}

function expectUnsupported(r: VatCalculationResult) {
  assert.equal(r.status, 'unsupported_requires_manual_review');
  if (r.status !== 'unsupported_requires_manual_review') throw new Error('unreachable');
  return r;
}

describe('China 2026 deterministic VAT rules (small-scale domestic ordinary services)', () => {
  it('quarterly threshold boundary: 299,999.99 (exempt) vs 300,000.00 (FULL tax) vs 300,000.01 (FULL tax)', () => {
    const below = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [{
        id: 't1', label: '普通服务', amountExTaxCents: parseYuanToCents('299999.99'),
        taxObligationDate: '2026-03-15', isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(below.isBelowThreshold, true);
    assert.equal(below.totalTaxCents, '0.00');

    const exact = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [{
        id: 't1', label: '普通服务', amountExTaxCents: parseYuanToCents('300000.00'),
        taxObligationDate: '2026-03-15', isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(exact.isBelowThreshold, false);
    assert.equal(exact.totalTaxCents, '3000.00'); // FULL amount taxed at 1%, NOT just excess!

    const over = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [{
        id: 't1', label: '普通服务', amountExTaxCents: parseYuanToCents('300000.01'),
        taxObligationDate: '2026-03-15', isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(over.isBelowThreshold, false);
    assert.equal(over.totalTaxCents, '3000.00'); // 300000.01 * 0.01 = 3000.0001 -> 3000.00
  });

  it('200k uninvoiced + 50k waived-exemption 1% special -> ONLY special taxed vs 250k + 50k -> FULL taxed', () => {
    const partialWaive = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [
        {
          id: 'ord', label: '未开票普通服务', amountExTaxCents: parseYuanToCents('200000.00'),
          taxObligationDate: '2026-01-10', isSpecialInvoice: false, isUninvoiced: true,
          transactionScope: 'domestic_ordinary_service',
        },
        {
          id: 'sp', label: '放弃免税开 1% 专票', amountExTaxCents: parseYuanToCents('50000.00'),
          taxObligationDate: '2026-02-10', isSpecialInvoice: true, waiveExemption: true, waiveReduction: false,
          transactionScope: 'domestic_ordinary_service',
        },
      ],
    }));
    assert.equal(partialWaive.isBelowThreshold, true);
    assert.equal(partialWaive.totalTaxCents, '500.00'); // ONLY the 50k special invoice at 1%!
    assert.equal(partialWaive.lines[0]!.treatment, 'exempt_below_threshold');
    assert.equal(partialWaive.lines[1]!.treatment, 'taxable_reduced_1pct');
    assert.equal(partialWaive.lines[1]!.appliedRateBps, '100');

    const hitsThreshold = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [
        {
          id: 'ord', label: '未开票普通服务', amountExTaxCents: parseYuanToCents('250000.00'),
          taxObligationDate: '2026-01-10', isSpecialInvoice: false, isUninvoiced: true,
          transactionScope: 'domestic_ordinary_service',
        },
        {
          id: 'sp', label: '专票', amountExTaxCents: parseYuanToCents('50000.00'),
          taxObligationDate: '2026-02-10', isSpecialInvoice: true, waiveExemption: true, waiveReduction: false,
          transactionScope: 'domestic_ordinary_service',
        },
      ],
    }));
    assert.equal(hitsThreshold.isBelowThreshold, false);
    assert.equal(hitsThreshold.totalTaxCents, '3000.00'); // FULL 300k taxed at 1%!
    assert.equal(hitsThreshold.lines[0]!.treatment, 'taxable_reduced_1pct');
    assert.equal(hitsThreshold.lines[1]!.treatment, 'taxable_reduced_1pct');
  });

  it('supports waiving 1% reduction explicitly (3%) independently from waiving exemption', () => {
    const res = expectSupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'monthly',
      currency: 'CNY',
      taxPeriod: '2026-03',
      transactions: [{
        id: 'sp3', label: '放弃减税开 3% 专票', amountExTaxCents: parseYuanToCents('50000.00'),
        taxObligationDate: '2026-03-01', isSpecialInvoice: true, waiveExemption: true, waiveReduction: true,
        transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(res.isBelowThreshold, true);
    assert.equal(res.totalTaxCents, '1500.00');
    assert.equal(res.lines[0]!.treatment, 'taxable_statutory_3pct');
    assert.equal(res.lines[0]!.appliedRateBps, '300');
  });

  it('enforces policy effective window boundaries (2026-01-01..2027-12-31) and NEVER falls back to 3%', () => {
    for (const date of ['2026-01-01', '2027-12-31']) {
      expectSupported(calculateSmallScaleVat2026({
        taxpayerType: 'small_scale', filingCycle: 'monthly', currency: 'CNY', taxPeriod: date.slice(0, 7),
        transactions: [{
          id: 'ok', label: 'in window', amountExTaxCents: 100000n, taxObligationDate: date,
          isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
        }],
      }));
    }

    for (const date of ['2025-12-31', '2028-01-01']) {
      const out = expectUnsupported(calculateSmallScaleVat2026({
        taxpayerType: 'small_scale', filingCycle: 'monthly', currency: 'CNY', taxPeriod: date.slice(0, 7),
        transactions: [{
          id: 'out', label: 'out of window', amountExTaxCents: 100000n, taxObligationDate: date,
          isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
        }],
      }));
      assert.equal(out.reasonCode, 'POLICY_DATE_OUT_OF_WINDOW');
    }
  });

  it('explicitly rejects unimplemented scenarios (general 6%/13%, real estate, cross-border, embedded software, per-occurrence)', () => {
    const gen = expectUnsupported(calculateSmallScaleVat2026({
      taxpayerType: 'general', filingCycle: 'monthly', currency: 'CNY', taxPeriod: '2026-02',
      transactions: [{
        id: 'g1', label: '6%?', amountExTaxCents: parseYuanToCents('100000.00'),
        taxObligationDate: '2026-02-01', isSpecialInvoice: true, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(gen.reasonCode, 'GENERAL_TAXPAYER_NOT_SUPPORTED');

    for (const scope of ['real_estate_sale_or_lease', 'land_use_right_transfer', 'cross_border', 'margin_scheme', 'per_occurrence', 'goods_or_embedded_software'] as const) {
      const r = expectUnsupported(calculateSmallScaleVat2026({
        taxpayerType: 'small_scale', filingCycle: 'quarterly', currency: 'CNY', taxPeriod: '2026-Q1',
        transactions: [{
          id: scope, label: scope, amountExTaxCents: 100000n, taxObligationDate: '2026-02-01',
          isSpecialInvoice: false, transactionScope: scope,
        }],
      }));
      assert.equal(r.reasonCode, 'UNSUPPORTED_TRANSACTION_SCOPE');
    }
  });

  it('5M general taxpayer threshold: equal does NOT trigger; > 5M triggers review without auto-mutating identity; warns on amended periods', () => {
    const eq = assessGeneralTaxpayerThreshold('quarterly', [
      { taxPeriod: '2025-Q2', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1000000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
      { taxPeriod: '2025-Q3', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1500000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
      { taxPeriod: '2025-Q4', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1500000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
      { taxPeriod: '2026-Q1', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1000000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
    ]);
    assert.equal(eq.status, 'below_or_equal_threshold');
    assert.equal(eq.autoMutatedTaxpayerType, false);

    const over = assessGeneralTaxpayerThreshold('quarterly', [
      { taxPeriod: '2025-Q2', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1000000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
      { taxPeriod: '2025-Q3', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1500000.00'), excludedOccasionalSalesCents: 0n, isAmended: true, isVerified: true },
      { taxPeriod: '2025-Q4', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1500000.00'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
      { taxPeriod: '2026-Q1', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('1000000.01'), excludedOccasionalSalesCents: 0n, isAmended: false, isVerified: true },
    ]);
    assert.equal(over.status, 'exceeded_registration_review_required');
    assert.equal(over.hasAmendedPeriods, true);
    assert.equal(over.autoMutatedTaxpayerType, false);
    assert.ok(over.warnings.some((w) => w.includes('更正/补报')));

    // Occasional sales exclusion brings net <= 5M
    const excluded = assessGeneralTaxpayerThreshold('quarterly', [
      { taxPeriod: '2026-Q1', periodKind: 'quarterly', verifiedTaxableSalesExTaxCents: parseYuanToCents('5200000.00'), excludedOccasionalSalesCents: parseYuanToCents('300000.00'), isAmended: false, isVerified: true },
    ]);
    assert.equal(excluded.status, 'below_or_equal_threshold');
    assert.equal(excluded.netRollingSalesExTaxCents, '4900000.00');
  });

  it('rejects cross-period mixing (Q1 + Q3 in 2026-Q1), mismatched taxPeriod format, and invalid calendar dates', () => {
    const crossQuarter = expectUnsupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale',
      filingCycle: 'quarterly',
      currency: 'CNY',
      taxPeriod: '2026-Q1',
      transactions: [
        {
          id: 'q1', label: 'Q1 交易', amountExTaxCents: parseYuanToCents('200000.00'),
          taxObligationDate: '2026-02-10', isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
        },
        {
          id: 'q3', label: 'Q3 交易误混入', amountExTaxCents: parseYuanToCents('150000.00'),
          taxObligationDate: '2026-08-10', isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
        },
      ],
    }));
    assert.equal(crossQuarter.reasonCode, 'TRANSACTION_PERIOD_MISMATCH');

    const badFormat = expectUnsupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale', filingCycle: 'quarterly', currency: 'CNY', taxPeriod: '2026-02',
      transactions: [{
        id: 't1', label: 't1', amountExTaxCents: 10000n, taxObligationDate: '2026-02-01',
        isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(badFormat.reasonCode, 'INVALID_TAX_PERIOD');

    const badDate = expectUnsupported(calculateSmallScaleVat2026({
      taxpayerType: 'small_scale', filingCycle: 'quarterly', currency: 'CNY', taxPeriod: '2026-Q1',
      transactions: [{
        id: 't1', label: 't1', amountExTaxCents: 10000n, taxObligationDate: '2026-02-30',
        isSpecialInvoice: false, transactionScope: 'domestic_ordinary_service',
      }],
    }));
    assert.equal(badDate.reasonCode, 'INVALID_OR_MISSING_OBLIGATION_DATE');
  });
});
