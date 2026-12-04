export interface Asset {
  mint: string;
  symbol: string;
  priceUsd: number;
}

export interface Pool {
  name: string;
  pair: string;
}

export interface AssetPoolProvider {
  findAssetAndPool(mint: string): Promise<{ asset: Asset; pool: Pool; source: string } | null>;
}

export interface ExecutionQuote {
  timestamp: string;
  proceedsUsd: number;
  source: string;
  inputs: {
    positionUsd: number;
    proceedsPerUsd: number;
    feesIncluded: boolean;
  };
}

export interface ExecutionQuoteProvider {
  quote(asset: Asset, pool: Pool, positionUsd: number): Promise<ExecutionQuote>;
}
