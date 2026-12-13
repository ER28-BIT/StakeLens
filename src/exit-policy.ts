export function parseMaxExitBps(value: string): number {
  const limit = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(limit) || limit > 10_000) {
    throw new Error('--max-exit-bps must be a decimal from 0 to 10000');
  }
  return limit;
}

export function evaluateExit(positionUsd: number, estimatedProceedsUsd: number, maxExitBps: number) {
  if (!Number.isFinite(positionUsd) || positionUsd <= 0 ||
      !Number.isFinite(estimatedProceedsUsd) || estimatedProceedsUsd < 0) {
    throw new Error('Verified report does not contain usable quote amounts');
  }
  const estimatedExitCostBps = (positionUsd - estimatedProceedsUsd) / positionUsd * 10_000;
  return {
    outcome: estimatedExitCostBps <= maxExitBps ? 'within_limit' : 'hold_for_review',
    estimatedExitCostBps,
  };
}
