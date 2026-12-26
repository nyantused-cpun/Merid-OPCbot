/**
 * Exact monetary arithmetic in CNY cents using BigInt.
 *
 * JSON serialization MUST use decimal strings (e.g. "106000.00"), NEVER JS number.
 * Bounds protect SQLite signed 64-bit INTEGER safety and absurd input bugs.
 */

export const MAX_SINGLE_AMOUNT_CENTS = 99_999_999_999_999n; // ¥999,999,999,999.99
export const MAX_AGGREGATE_AMOUNT_CENTS = 9_000_000_000_000_000n; // well below INT64_MAX

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

export function assertAmountInBounds(cents: bigint, label = 'amount'): bigint {
  if (typeof cents !== 'bigint') {
    throw new MoneyError(`${label} must be bigint cents (never JS number)`);
  }
  const abs = cents < 0n ? -cents : cents;
  if (abs > MAX_SINGLE_AMOUNT_CENTS) {
    throw new MoneyError(`${label} exceeds max single amount bound`);
  }
  return cents;
}

export function assertAggregateInBounds(cents: bigint, label = 'aggregate'): bigint {
  if (typeof cents !== 'bigint') {
    throw new MoneyError(`${label} must be bigint cents (never JS number)`);
  }
  const abs = cents < 0n ? -cents : cents;
  if (abs > MAX_AGGREGATE_AMOUNT_CENTS) {
    throw new MoneyError(`${label} exceeds max aggregate amount bound`);
  }
  return cents;
}

/**
 * Parses a strict decimal yuan string (up to 2 fractional digits) into bigint cents.
 * Accepts "106000", "106000.5", "106000.00", "-40000.25".
 * Rejects scientific notation, commas, currency symbols, or >2 decimal places.
 */
export function parseYuanToCents(input: string): bigint {
  if (typeof input !== 'string') {
    throw new MoneyError('yuan amount must be a decimal string');
  }
  const trimmed = input.trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new MoneyError(`invalid decimal yuan string: "${trimmed}"`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2] ?? '0');
  const fracRaw = match[3] ?? '';
  const frac = BigInt(fracRaw.padEnd(2, '0'));
  const cents = sign * (whole * 100n + frac);
  return assertAmountInBounds(cents);
}

/**
 * Formats bigint cents to a strict 2-decimal-place yuan string for JSON / CSV / UI.
 * Example: 10600000n -> "106000.00", -4000000n -> "-40000.00".
 */
export function formatCentsToYuan(cents: bigint): string {
  if (typeof cents !== 'bigint') {
    throw new MoneyError('cents must be bigint');
  }
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

/**
 * Parses a decimal tax-rate string (e.g. "0.01", "0.03", "0.06", "0.13", "0")
 * into integer basis points (100n = 1%, 300n = 3%, 600n = 6%, 1300n = 13%).
 */
export function parseRateDecimalToBps(input: string): bigint {
  const trimmed = input.trim();
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(trimmed);
  if (!match) {
    throw new MoneyError(`invalid tax rate decimal: "${trimmed}"`);
  }
  const whole = BigInt(match[1] ?? '0');
  const frac = BigInt((match[2] ?? '').padEnd(4, '0'));
  const bps = whole * 10_000n + frac;
  if (bps < 0n || bps > 10_000n) {
    throw new MoneyError(`tax rate out of range: "${trimmed}"`);
  }
  return bps;
}

/**
 * Deterministic half-up (round away from zero on exact .5) integer division.
 * Used for tax calculations with explicit denominator > 0n.
 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new MoneyError('denominator must be positive');
  }
  const neg = numerator < 0n;
  const absNum = neg ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return neg ? -rounded : rounded;
}

/**
 * Splits a tax-inclusive amount into exact ex-tax + tax cents with zero drift.
 * Guarantees exTaxCents + taxCents === incTaxCents.
 */
export function splitTaxInclusive(
  incTaxCents: bigint,
  rateBps: bigint,
): { exTaxCents: bigint; taxCents: bigint; incTaxCents: bigint } {
  assertAmountInBounds(incTaxCents, 'incTaxCents');
  if (rateBps < 0n || rateBps > 10_000n) {
    throw new MoneyError('rateBps out of range [0, 10000]');
  }
  const exTaxCents = divRoundHalfUp(incTaxCents * 10_000n, 10_000n + rateBps);
  const taxCents = incTaxCents - exTaxCents;
  return { exTaxCents, taxCents, incTaxCents };
}

/**
 * Computes tax from an ex-tax amount using deterministic half-up rounding.
 * Guarantees exTaxCents + taxCents === incTaxCents.
 */
export function computeTaxFromExTax(
  exTaxCents: bigint,
  rateBps: bigint,
): { exTaxCents: bigint; taxCents: bigint; incTaxCents: bigint } {
  assertAmountInBounds(exTaxCents, 'exTaxCents');
  if (rateBps < 0n || rateBps > 10_000n) {
    throw new MoneyError('rateBps out of range [0, 10000]');
  }
  const taxCents = divRoundHalfUp(exTaxCents * rateBps, 10_000n);
  return { exTaxCents, taxCents, incTaxCents: exTaxCents + taxCents };
}
