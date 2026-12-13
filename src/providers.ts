export interface Asset {
  mint: string;
  symbol: string;
  priceUsd: number;
}

export interface Pool {
  name: string;
  pair: string;
  address?: string;
}

export interface AssetPoolProvider {
  findAssetAndPool(mint: string): Promise<{ asset: Asset; pool: Pool; source: string; observedAt?: string; endpoints?: string[] } | null>;
}

export interface ExecutionQuote {
  timestamp: string;
  proceedsUsd: number;
  source: string;
  inputs: {
    positionUsd: number;
    proceedsPerUsd?: number;
    inputMint?: string;
    outputMint?: string;
    inputAmountAtomic?: string;
    outputAmountAtomic?: string;
    minimumOutputAtomic?: string;
    slippageBps?: number;
    networkFeesIncluded?: boolean;
    routePoolAddresses?: string[];
    quoteId?: string;
    feesIncluded: boolean;
  };
}

export interface ExecutionQuoteProvider {
  quote(asset: Asset, pool: Pool, positionUsd: number): Promise<ExecutionQuote>;
}
