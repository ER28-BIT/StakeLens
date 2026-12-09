import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import type { AssetPoolProvider, ExecutionQuoteProvider } from './providers.js';

export class InputError extends Error {}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function isSolanaMint(mint: string): boolean {
  if (mint.length === 0 || mint.length > 44) return false;
  let value = 0n;
  for (const character of mint) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) return false;
    value = value * 58n + BigInt(digit);
  }
  let bytes = 0;
  while (value > 0n) {
    bytes++;
    value >>= 8n;
  }
  return bytes + (mint.match(/^1*/)?.[0].length ?? 0) === 32;
}

export function parsePositionUsd(value: string): number {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
    throw new InputError('positionUsd must be a positive finite USD amount');
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new InputError('positionUsd must be a positive finite USD amount');
  }
  return amount;
}

export function digestReport(report: unknown): string {
  const canonical = canonicalize(report);
  if (canonical === undefined) throw new Error('Report is not JSON');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export async function assess(
  mint: string,
  positionUsd: number,
  assetPoolProvider: AssetPoolProvider,
  quoteProvider: ExecutionQuoteProvider,
) {
  if (!isSolanaMint(mint)) throw new InputError('mint must be a valid base58-encoded 32-byte Solana address');
  if (!Number.isFinite(positionUsd) || positionUsd <= 0) {
    throw new InputError('positionUsd must be a positive finite USD amount');
  }
  const market = await assetPoolProvider.findAssetAndPool(mint);
  if (!market) throw new InputError('unsupported asset');
  const quote = await quoteProvider.quote(market.asset, market.pool, positionUsd);
  const exitCostUsd = positionUsd - quote.proceedsUsd;
  const report = {
    tokenMint: mint,
    positionUsd,
    quoteTimestamp: quote.timestamp,
    estimatedProceedsUsd: quote.proceedsUsd,
    estimatedExitCostUsd: exitCostUsd,
    estimatedExitCostBps: (exitCostUsd / positionUsd) * 10_000,
    market,
    quote: { source: quote.source, inputs: quote.inputs },
  };
  return {
    report,
    receipt: { canonicalization: 'RFC 8785', algorithm: 'SHA-256', digest: digestReport(report) },
  };
}
