import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';

async function main() {
  const [mint, positionUsd, baseUrl = 'http://127.0.0.1:3000'] = process.argv.slice(2);
  if (!mint || !positionUsd || process.argv.length > 5) {
    throw new Error('Usage: npm run cli -- <mint> <positionUsd> [baseUrl]');
  }
  const url = new URL('/assessment', baseUrl);
  url.searchParams.set('mint', mint);
  url.searchParams.set('positionUsd', positionUsd);
  const response = await fetch(url);
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(`Assessment failed (${response.status}): ${JSON.stringify(body)}`);
  if (typeof body !== 'object' || body === null || !('report' in body) || !('receipt' in body)) {
    throw new Error('Invalid assessment response');
  }
  const receipt = body.receipt;
  const canonical = canonicalize(body.report);
  const digest = canonical === undefined ? '' : createHash('sha256').update(canonical, 'utf8').digest('hex');
  const verified = typeof receipt === 'object' && receipt !== null &&
    'canonicalization' in receipt && receipt.canonicalization === 'RFC 8785' &&
    'algorithm' in receipt && receipt.algorithm === 'SHA-256' &&
    'digest' in receipt && receipt.digest === digest && digest !== '';
  console.log(JSON.stringify(body.report, null, 2));
  console.log(`Receipt verification: ${verified ? 'passed' : 'failed'}`);
  if (!verified) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
