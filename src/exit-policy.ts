export function parseMaxExitBps(value: string): number {
  const limit = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(limit) || limit > 10_000) {
    throw new Error('--max-exit-bps must be a decimal from 0 to 10000');
  }
  return limit;
}

// Convert the decimal representation of a finite, nonnegative number to a fraction.
function decimalFraction(value: number): [bigint, bigint] {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = BigInt(whole + fraction);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? [digits, 10n ** BigInt(scale)] : [digits * 10n ** BigInt(-scale), 1n];
}

export function evaluateExit(positionUsd: number, estimatedProceedsUsd: number, maxExitBps: number) {
  if (!Number.isFinite(positionUsd) || positionUsd <= 0 ||
      !Number.isFinite(estimatedProceedsUsd) || estimatedProceedsUsd < 0) {
    throw new Error('Verified report does not contain usable quote amounts');
  }
  if (!Number.isFinite(maxExitBps) || maxExitBps < 0 || maxExitBps > 10_000) {
    throw new Error('Invalid maximum exit cost');
  }
  const [position, positionScale] = decimalFraction(positionUsd);
  const [proceeds, proceedsScale] = decimalFraction(estimatedProceedsUsd);
  const [limit, limitScale] = decimalFraction(maxExitBps);
  // Compare (position - proceeds) * 10,000 <= position * limit exactly.
  const cost = (position * proceedsScale - proceeds * positionScale) * 10_000n * limitScale;
  const ceiling = position * proceedsScale * limit;
  return {
    outcome: cost <= ceiling ? 'within_limit' : 'hold_for_review',
    estimatedExitCostBps: cost === ceiling ? maxExitBps : (positionUsd - estimatedProceedsUsd) / positionUsd * 10_000,
  };
}

export function largestPassingSize<T extends { positionUsd: number; outcome: string }>(results: readonly T[]) {
  return results.reduce<T | null>((largest, result) =>
    result.outcome === 'within_limit' && (!largest || result.positionUsd > largest.positionUsd)
      ? result : largest, null);
}
