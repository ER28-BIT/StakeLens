import assert from 'node:assert/strict';
import test from 'node:test';
import { assess } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
import { coinGeckoProvider, raydiumProvider, UpstreamError } from '../src/live-providers.js';

test('uses CoinGecko for market context and passes the exact size to Raydium', async () => {
  const pool = '2uoKbPEidR7KAMYtY4x7xdkHXWqYib5k4CutJauSL3Mc';
  const market = coinGeckoProvider('test-key', async (request, options) => {
    assert.equal(new Headers(options?.headers).get('x-cg-pro-api-key'), 'test-key');
    return Response.json(String(request).endsWith('/pools')
      ? { data: [{ attributes: { address: pool, name: 'JitoSOL / SOL' } }] }
      : { data: { attributes: { token_prices: { [JITOSOL_MINT]: '80' } } } });
  });
  let requestedAmount: string | null = null;
  const quotes = raydiumProvider(async (request, options) => {
    assert.equal(options?.headers, undefined);
    const url = new URL(String(request));
    requestedAmount = url.searchParams.get('amount');
    return Response.json({
      success: true, id: 'test-quote', data: {
        swapType: 'BaseIn', inputMint: JITOSOL_MINT, inputAmount: requestedAmount,
        outputMint: url.searchParams.get('outputMint'), outputAmount: '99000000',
        otherAmountThreshold: '98505000', slippageBps: 50, routePlan: [{ poolId: pool }],
      },
    });
  });
  const { report } = await assess(JITOSOL_MINT, 100, market, quotes);
  assert.equal(requestedAmount, '1250000000');
  assert.equal(report.market.pool.address, pool);
  assert.equal(report.estimatedProceedsUsd, 99);
  assert.equal(report.estimatedExitCostBps, 100);
  assert.equal(report.quote.inputs.networkFeesIncluded, false);
  await assert.rejects(assess(JITOSOL_MINT, 100, market,
    raydiumProvider(async () => Response.json({ success: false }))), UpstreamError);
});
