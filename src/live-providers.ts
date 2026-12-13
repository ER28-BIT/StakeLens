import { InputError, isSolanaMint } from './assessment.js';
import { JITOSOL_MINT } from './fixtures.js';
import type { AssetPoolProvider, ExecutionQuoteProvider } from './providers.js';

const COINGECKO = 'https://pro-api.coingecko.com/api/v3';
const RAYDIUM = 'https://transaction-v1.raydium.io/compute/swap-base-in';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JITOSOL_SCALE = 1e9;
const USDC_SCALE = 1e6;
const SLIPPAGE_BPS = 50;

export class UpstreamError extends Error {}

async function fetchJson<T>(url: string, source: string, fetcher: typeof fetch, headers?: HeadersInit): Promise<T> {
  try {
    const response = await fetcher(url, { headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json() as T;
  } catch {
    throw new UpstreamError(source + ' request failed');
  }
}

type PriceResponse = { data?: { attributes?: { token_prices?: Record<string, string> } } };
type PoolsResponse = { data?: { attributes?: { address?: string; name?: string } }[] };

export function coinGeckoProvider(key: string, fetcher = fetch): AssetPoolProvider {
  return {
    async findAssetAndPool(mint) {
      if (mint !== JITOSOL_MINT) return null;
      const priceUrl = COINGECKO + '/onchain/simple/networks/solana/token_price/' + mint;
      const poolsUrl = COINGECKO + '/onchain/networks/solana/tokens/' + mint + '/pools';
      const headers = { 'x-cg-pro-api-key': key };
      const [price, pools] = await Promise.all([
        fetchJson<PriceResponse>(priceUrl, 'CoinGecko price', fetcher, headers),
        fetchJson<PoolsResponse>(poolsUrl, 'CoinGecko pools', fetcher, headers),
      ]);
      const rawPrice = price?.data?.attributes?.token_prices?.[mint];
      const priceUsd = typeof rawPrice === 'string' ? Number(rawPrice) : NaN;
      const topPool = pools?.data?.[0]?.attributes;
      if (!Number.isFinite(priceUsd) || priceUsd <= 0 || typeof topPool?.name !== 'string' ||
          typeof topPool.address !== 'string' || !isSolanaMint(topPool.address)) {
        throw new UpstreamError('CoinGecko did not return usable JitoSOL market data');
      }
      return {
        asset: { mint, symbol: 'JitoSOL', priceUsd },
        pool: { name: topPool.name, pair: topPool.name, address: topPool.address },
        source: 'CoinGecko Onchain API (market context)',
        observedAt: new Date().toISOString(),
        endpoints: [priceUrl, poolsUrl],
      };
    },
  };
}

type RaydiumResponse = {
  success?: boolean;
  id?: string;
  data?: {
    swapType?: string;
    inputMint?: string;
    outputMint?: string;
    inputAmount?: string;
    outputAmount?: string;
    otherAmountThreshold?: string;
    slippageBps?: number;
    routePlan?: { poolId?: string }[];
  };
};

function atomic(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,20}$/.test(value) && BigInt(value) <= 2n ** 64n - 1n;
}

export function raydiumProvider(fetcher = fetch): ExecutionQuoteProvider {
  return {
    async quote(asset, _pool, positionUsd) {
      const units = Math.floor(positionUsd / asset.priceUsd * JITOSOL_SCALE);
      if (!Number.isSafeInteger(units) || units < 1) {
        throw new InputError('positionUsd is outside the supported JitoSOL quote size');
      }
      const inputAmountAtomic = String(units);
      const url = new URL(RAYDIUM);
      url.search = new URLSearchParams({
        inputMint: asset.mint, outputMint: USDC_MINT, amount: inputAmountAtomic,
        slippageBps: String(SLIPPAGE_BPS), txVersion: 'V0',
      }).toString();
      const response = await fetchJson<RaydiumResponse>(url.href, 'Raydium quote', fetcher);
      const data = response?.data;
      if (response?.success !== true || typeof response.id !== 'string' ||
          data?.swapType !== 'BaseIn' || data.inputMint !== asset.mint ||
          data.outputMint !== USDC_MINT || data.inputAmount !== inputAmountAtomic ||
          data.slippageBps !== SLIPPAGE_BPS || !atomic(data.outputAmount) ||
          !atomic(data.otherAmountThreshold) || Number(data.outputAmount) > Number.MAX_SAFE_INTEGER ||
          BigInt(data.otherAmountThreshold) > BigInt(data.outputAmount) || BigInt(data.outputAmount) === 0n ||
          !Array.isArray(data.routePlan) || !data.routePlan.length ||
          !data.routePlan.every(hop => typeof hop?.poolId === 'string' && isSolanaMint(hop.poolId))) {
        throw new UpstreamError('Raydium did not return a usable quote for the requested size');
      }
      return {
        timestamp: new Date().toISOString(),
        proceedsUsd: Number(data.outputAmount) / USDC_SCALE,
        source: 'Raydium Trade API (Solana mainnet ExactIn quote)',
        inputs: {
          positionUsd, inputMint: asset.mint, outputMint: USDC_MINT, inputAmountAtomic,
          outputAmountAtomic: data.outputAmount, minimumOutputAtomic: data.otherAmountThreshold,
          slippageBps: SLIPPAGE_BPS, feesIncluded: true, networkFeesIncluded: false,
          routePoolAddresses: data.routePlan.map(hop => hop.poolId!), quoteId: response.id,
        },
      };
    },
  };
}
