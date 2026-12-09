import type { AssetPoolProvider, ExecutionQuoteProvider } from './providers.js';

export const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';

export const fixtureAssetPoolProvider: AssetPoolProvider = {
  async findAssetAndPool(mint) {
    if (mint !== JITOSOL_MINT) return null;
    return {
      asset: { mint, symbol: 'JitoSOL', priceUsd: 100 },
      pool: { name: 'Example JitoSOL/USDC pool', pair: 'JitoSOL/USDC' },
      source: 'local fixture (not CoinGecko or live market data)',
    };
  },
};

export const fixtureQuoteProvider: ExecutionQuoteProvider = {
  async quote(_asset, _pool, positionUsd) {
    const proceedsPerUsd = 0.99;
    return {
      timestamp: new Date().toISOString(),
      proceedsUsd: positionUsd * proceedsPerUsd,
      source: 'local fixture (not a live execution quote)',
      inputs: { positionUsd, proceedsPerUsd, feesIncluded: true },
    };
  },
};
