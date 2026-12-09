import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import canonicalize from 'canonicalize';
import { createApiServer } from '../src/api.js';
import { digestReport } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
let server: Server;
let baseUrl: string;

async function listen(instance: Server): Promise<string> {
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  assert(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

before(async () => {
  server = createApiServer();
  baseUrl = await listen(server);
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('assessment returns fixture inputs, proceeds, cost and a verifiable receipt', async () => {
  const response = await fetch(`${baseUrl}/assessment?mint=${JITOSOL_MINT}&positionUsd=10000`);
  assert.equal(response.status, 200);
  const { report, receipt } = await response.json();
  assert.equal(report.tokenMint, JITOSOL_MINT);
  assert.equal(report.positionUsd, 10000);
  assert(!Number.isNaN(Date.parse(report.quoteTimestamp)));
  assert.equal(report.estimatedProceedsUsd, 9900);
  assert.equal(report.estimatedExitCostUsd, report.positionUsd - report.estimatedProceedsUsd);
  assert.equal(report.estimatedExitCostBps, 100);
  assert.equal(report.quote.inputs.positionUsd, 10000);
  assert.equal(report.quote.inputs.proceedsPerUsd, 0.99);
  assert.equal(report.quote.inputs.feesIncluded, true);
  assert.match(report.market.source, /fixture/);
  assert.match(report.quote.source, /fixture/);
  assert.deepEqual(receipt, {
    canonicalization: 'RFC 8785',
    algorithm: 'SHA-256',
    digest: createHash('sha256').update(canonicalize(report)!, 'utf8').digest('hex'),
  });
  const result = await execFileAsync(process.execPath, [cli, JITOSOL_MINT, '10000', baseUrl]);
  assert.match(result.stdout, /Receipt verification: passed/);
});

test('rejects invalid and unsupported inputs with clear errors', async () => {
  const cases: Array<[string, RegExp]> = [
    ['', /mint/],
    [`mint=not-a-mint&positionUsd=1`, /mint/],
    [`mint=111111111111111111111111111111111&positionUsd=1`, /mint/],
    [`mint=11111111111111111111111111111111&positionUsd=1`, /unsupported asset/],
    [`mint=${JITOSOL_MINT}`, /positionUsd/],
    ...['0', '-1', 'NaN', 'Infinity', '1e999', '1abc', ''].map((value): [string, RegExp] =>
      [`mint=${JITOSOL_MINT}&positionUsd=${value}`, /positionUsd/]),
    [`mint=${JITOSOL_MINT}&mint=${JITOSOL_MINT}&positionUsd=1`, /exactly one mint/],
    [`mint=${JITOSOL_MINT}&positionUsd=1&positionUsd=2`, /exactly one positionUsd/],
  ];
  for (const [query, message] of cases) {
    const response = await fetch(`${baseUrl}/assessment?${query}`);
    assert.equal(response.status, 400, query);
    assert.match((await response.json()).error, message, query);
  }
});

test('RFC 8785 canonicalization is deterministic across property order', () => {
  const first = { z: [{ b: 2, a: 1 }], a: 'value' };
  const second = { a: 'value', z: [{ a: 1, b: 2 }] };
  assert.equal(canonicalize(first), '{"a":"value","z":[{"a":1,"b":2}]}');
  assert.equal(digestReport(first), digestReport(second));
  assert.match(digestReport(first), /^[0-9a-f]{64}$/);
});

test('CLI rejects a modified report with the original receipt', async () => {
  const original = { positionUsd: 100, estimatedProceedsUsd: 99 };
  const altered = { ...original, estimatedProceedsUsd: 100 };
  const fake = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      report: altered,
      receipt: { canonicalization: 'RFC 8785', algorithm: 'SHA-256', digest: digestReport(original) },
    }));
  });
  const fakeUrl = await listen(fake);
  try {
    await assert.rejects(execFileAsync(process.execPath, [cli, JITOSOL_MINT, '100', fakeUrl]), (error: unknown) => {
      assert(error instanceof Error && 'code' in error && 'stdout' in error);
      assert.equal(error.code, 1);
      assert.match(String(error.stdout), /Receipt verification: failed/);
      return true;
    });
  } finally {
    await new Promise<void>((resolve, reject) => fake.close((error) => error ? reject(error) : resolve()));
  }
});
