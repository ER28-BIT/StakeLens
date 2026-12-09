import { createServer } from 'node:http';
import { assess, InputError, parsePositionUsd } from './assessment.js';
import { fixtureAssetPoolProvider, fixtureQuoteProvider } from './fixtures.js';

export function createApiServer() {
  return createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json; charset=utf-8');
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
      const result = await assess(mints[0], parsePositionUsd(positions[0]), fixtureAssetPoolProvider, fixtureQuoteProvider);
      response.writeHead(200).end(JSON.stringify(result));
    } catch (error) {
      const isInputError = error instanceof InputError;
      response.writeHead(isInputError ? 400 : 500).end(JSON.stringify({
        error: isInputError ? error.message : 'internal server error',
      }));
    }
  });
}
