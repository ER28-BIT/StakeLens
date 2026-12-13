import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { isSolanaMint } from './assessment.js';
import { largestPassingSize, parseMaxExitBps } from './exit-policy.js';
import { amount } from './payment.js';

const run = promisify(execFile);
const sizes = [1000, 5000, 10000];
const budget = Number(amount) * sizes.length / 1_000_000;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'max-exit-bps': { type: 'string' },
      'max-total-usdc': { type: 'string' },
      'retry-dir': { type: 'string' },
    },
  });
  const [mint, baseUrl = 'http://127.0.0.1:3000'] = positionals;
  const maxExitBps = values['max-exit-bps'];
  const maximum = values['max-total-usdc'];
  const retryDir = values['retry-dir'];
  if (positionals.length > 2 || !mint || !isSolanaMint(mint) || !maxExitBps || !maximum || !retryDir) {
    throw new Error('Usage: npm run cli:compare -- <mint> [baseUrl] --max-exit-bps 20 --max-total-usdc 0.03 --retry-dir <private-dir>');
  }
  const limit = parseMaxExitBps(maxExitBps);
  if (!/^\d+(?:\.\d{1,6})?$/.test(maximum) || !Number.isFinite(Number(maximum)) || Number(maximum) < budget) {
    throw new Error(`Comparison requires a budget of at least ${budget.toFixed(2)} devnet USDC`);
  }

  const cli = fileURLToPath(new URL('./paid-cli.js', import.meta.url));
  const directory = resolve(retryDir);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const results = [];
  for (const size of sizes) {
    try {
      const { stdout } = await run(process.execPath, [cli, mint, String(size), baseUrl, '--max-exit-bps', maxExitBps, '--json'], {
        env: { ...process.env, STAKELENS_PAYMENT_RETRY_FILE: resolve(directory, `assessment-${size}.json`) },
        timeout: 90_000,
      });
      const result = JSON.parse(stdout);
      results.push(result);
      console.error(`Verified ${size} USD assessment: ${result.decision.estimatedExitCostBps.toFixed(2)} bps`);
    } catch (error) {
      const failure = error as Error & { stderr?: string };
      throw new Error(`Assessment at ${size} USD did not verify. Resume with the same retry directory. ${failure.stderr?.trim() || failure.message}`);
    }
  }
  const largest = largestPassingSize(results.map(result => result.decision as { positionUsd: number; outcome: string }));
  console.log(JSON.stringify({
    maxExitBps: limit,
    maximumDevnetUsdc: budget,
    largestPassingSizeUsd: largest?.positionUsd ?? null,
    assessments: results,
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
