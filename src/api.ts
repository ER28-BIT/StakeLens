import { createServer } from 'node:http';
import { assess, InputError, isSolanaMint, parsePositionUsd } from './assessment.js';
import { fixtureAssetPoolProvider, fixtureQuoteProvider, JITOSOL_MINT } from './fixtures.js';
import { UpstreamError } from './live-providers.js';
import type { AssetPoolProvider, ExecutionQuoteProvider } from './providers.js';
import type { createDevnetPayment } from './payment.js';

export function createApiServer(
  payment?: Awaited<ReturnType<typeof createDevnetPayment>>,
  providers: { market: AssetPoolProvider; quote: ExecutionQuoteProvider } = {
    market: fixtureAssetPoolProvider, quote: fixtureQuoteProvider,
  },
) {
  return createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.setHeader('cache-control', 'no-store');
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (request.method !== 'GET' || url.pathname !== '/assessment') {
      response.writeHead(404).end(JSON.stringify({ error: 'not found' }));
      return;
    }
    try {
      const mints = url.searchParams.getAll('mint');
      const positions = url.searchParams.getAll('positionUsd');
      if (mints.length !== 1) throw new InputError('provide exactly one mint');
      if (positions.length !== 1) throw new InputError('provide exactly one positionUsd');
      const positionUsd = parsePositionUsd(positions[0]);
      const assessRequest = () => assess(mints[0], positionUsd, providers.market, providers.quote);
      if (!payment) {
        const result = await assessRequest();
        response.writeHead(200).end(JSON.stringify(result));
        return;
      }
      if (!isSolanaMint(mints[0])) throw new InputError('mint must be a valid base58-encoded 32-byte Solana address');
      if (mints[0] !== JITOSOL_MINT) throw new InputError('unsupported asset');
      await payment(request, response, mints[0], positionUsd, assessRequest);
    } catch (error) {
      const isInputError = error instanceof InputError;
      const isUpstreamError = error instanceof UpstreamError;
      response.writeHead(isInputError ? 400 : isUpstreamError ? 502 : 500).end(JSON.stringify({
        error: isInputError || isUpstreamError ? error.message : 'internal server error',
      }));
    }
  });
}
