import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('independent verifier rejects a modified rehearsal report before contacting devnet', t => {
  const bundle = JSON.parse(readFileSync(new URL('../../docs/demo/rehearsal.json', import.meta.url), 'utf8'));
  bundle.report.estimatedProceedsUsd += 1;
  const directory = mkdtempSync(join(tmpdir(), 'stakelens-verifier-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'tampered.json');
  writeFileSync(path, JSON.stringify(bundle));
  const verifier = fileURLToPath(new URL('../src/verify-receipt.js', import.meta.url));
  const key = fileURLToPath(new URL('../../docs/demo/receipt-public.pem', import.meta.url));
  const result = spawnSync(process.execPath, [verifier, path, key], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Report does not match the signed receipt/);
  assert.equal(result.stdout, '');
});
