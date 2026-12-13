import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createKeyPairSignerFromBytes } from '@solana/kit';
import { HTTPFacilitatorClient } from '@x402/core/server';
import type { PaymentPayload } from '@x402/core/types';
import { createApiServer } from '../src/api.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
import { openPaidStore } from '../src/paid-store.js';
import { amount, asset, assessmentMemo, createDevnetPayment, network } from '../src/payment.js';

test('comparison CLI enforces budget, reuses paid authorizations, and stops after a verification failure', { timeout: 30_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'stakelens-compare-'));
  const store = openPaidStore(':memory:');
  const buyer = generateKeyPairSync('ed25519');
  const issuer = generateKeyPairSync('ed25519');
  const buyerBytes = Buffer.concat([
    buyer.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32),
    buyer.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
  ]);
  const { address: payer } = await createKeyPairSignerFromBytes(buyerBytes);
  const payTo = JITOSOL_MINT;
  const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
  const mintData = Buffer.alloc(82);
  mintData[44] = 6;
  mintData[45] = 1;
  const keyFile = join(directory, 'buyer.json');
  const publicFile = join(directory, 'receipt.pem');
  writeFileSync(keyFile, JSON.stringify([...buyerBytes]), { mode: 0o600 });
  writeFileSync(publicFile, issuer.publicKey.export({ type: 'spki', format: 'pem' }));

  const settlements = new Map<string, string>();
  const requests: { size: number; authorization: string | undefined }[] = [];
  let failMemo: string | undefined;
  let payment: Awaited<ReturnType<typeof createDevnetPayment>>;
  const api = createApiServer((...args) => payment(...args));
  t.mock.method(HTTPFacilitatorClient.prototype, 'getSupported', async () => ({
    kinds: [{ x402Version: 2, scheme: 'exact', network, extra: { feePayer: asset } }],
  }));
  const verification = t.mock.method(HTTPFacilitatorClient.prototype, 'verify', async () => ({ isValid: true, payer }));
  const settlement = t.mock.method(HTTPFacilitatorClient.prototype, 'settle', async (authorization: PaymentPayload) => {
    const transaction = String(settlements.size + 2).repeat(64);
    settlements.set(transaction, String(authorization.accepted.extra.memo));
    return { success: true, network, payer, transaction };
  });

  const server = createServer(async (request, response) => {
    if (request.url !== '/rpc') {
      requests.push({
        size: Number(new URL(request.url!, 'http://localhost').searchParams.get('positionUsd')),
        authorization: request.headers['payment-signature'] as string | undefined,
      });
      api.emit('request', request, response);
      return;
    }

    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString());
    const context = { slot: 1 };
    let result: unknown;
    switch (rpc.method) {
      case 'getAccountInfo':
        result = { context, value: {
          owner: tokenProgram, lamports: 1, executable: false, rentEpoch: 0, space: 82,
          data: [mintData.toString('base64'), 'base64'],
        } };
        break;
      case 'getLatestBlockhash':
        result = { context, value: { blockhash: failMemo ? payTo : '11111111111111111111111111111111', lastValidBlockHeight: 2 } };
        break;
      case 'getTransaction': {
        const transaction = rpc.params[0];
        const memo = settlements.get(transaction);
        if (!memo || memo === failMemo) {
          result = null;
          break;
        }
        const balance = (accountIndex: number, owner: string, units: string) =>
          ({ accountIndex, owner, mint: asset, uiTokenAmount: { amount: units } });
        result = {
          slot: 1,
          meta: {
            err: null,
            preTokenBalances: [balance(1, payer, amount), balance(2, payTo, '0')],
            postTokenBalances: [balance(1, payer, '0'), balance(2, payTo, amount)],
          },
          transaction: { signatures: [transaction], message: {
            accountKeys: [{ pubkey: payer, signer: true }, { pubkey: 'source' }, { pubkey: 'destination' }],
            instructions: [
              { programId: memoProgram, parsed: memo },
              { programId: tokenProgram, parsed: { type: 'transferChecked', info: {
                authority: payer, mint: asset, source: 'source', destination: 'destination',
                tokenAmount: { amount, decimals: 6 },
              } } },
            ],
          } },
        };
        break;
      }
      default:
        response.writeHead(400).end('Unexpected RPC method');
        return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  }).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const rpcUrl = origin + '/rpc';
  payment = await createDevnetPayment(payTo, issuer.privateKey, origin, store);

  // Keep the real x402 SDK, but route its devnet requests to local test fixtures.
  const preload = `
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === 'https://api.devnet.solana.com') return originalFetch(${JSON.stringify(rpcUrl)}, init);
      if (url.origin !== ${JSON.stringify(origin)}) throw new Error('Unexpected external fetch');
      return originalFetch(input, init);
    };
  `;
  const cli = fileURLToPath(new URL('../src/compare-exits.js', import.meta.url));
  const run = (budget: string, retryDirectory: string) =>
    new Promise<{ code: string | number | null; stdout: string; stderr: string }>(resolve => {
      execFile(process.execPath, [cli, JITOSOL_MINT, origin, '--max-exit-bps', '100',
        '--max-total-usdc', budget, '--retry-dir', retryDirectory], {
        env: {
          ...process.env, NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(preload),
          STAKELENS_DEVNET_RPC: rpcUrl, STAKELENS_DEVNET_BUYER_KEYPAIR_FILE: keyFile,
          STAKELENS_DEVNET_PAY_TO: payTo, STAKELENS_RECEIPT_PUBLIC_KEY_FILE: publicFile,
        },
        timeout: 10_000,
      }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? null : 0, stdout, stderr }));
    });

  const retryDir = join(directory, 'retry');
  const underBudget = await run('0.029999', retryDir);
  assert.equal(underBudget.code, 1);
  assert.match(underBudget.stderr, /requires a budget/);
  assert.equal(underBudget.stdout, '');
  assert.equal(requests.length, 0);
  assert.equal(verification.mock.callCount(), 0);
  assert.equal(settlement.mock.callCount(), 0);
  assert.equal(existsSync(retryDir), false);

  const first = await run('0.03', retryDir);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).largestPassingSizeUsd, 10000);
  assert.equal(verification.mock.callCount(), 3);
  assert.equal(settlement.mock.callCount(), 3);
  assert.deepEqual(requests.map(({ size }) => size), [1000, 1000, 5000, 5000, 10000, 10000]);
  const authorizations = requests.filter(request => request.authorization);
  assert.equal(new Set(authorizations.map(request => request.authorization)).size, 3);
  for (const { size, authorization } of authorizations) {
    assert.equal(JSON.parse(readFileSync(join(retryDir, `assessment-${size}.json`), 'utf8')).authorization, authorization);
  }

  requests.length = 0;
  const retry = await run('0.03', retryDir);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(retry.stdout, first.stdout);
  assert.deepEqual(requests, authorizations);
  assert.equal(verification.mock.callCount(), 3);
  assert.equal(settlement.mock.callCount(), 3);

  requests.length = 0;
  failMemo = assessmentMemo(JITOSOL_MINT, 5000);
  const failureDir = join(directory, 'failure');
  const failure = await run('0.03', failureDir);
  assert.equal(failure.code, 1);
  assert.equal(failure.stdout, '');
  assert.match(failure.stderr, /Assessment at 5000 USD did not verify.*unavailable, unconfirmed, or failed/);
  assert.deepEqual(requests.map(({ size }) => size), [1000, 1000, 5000, 5000]);
  assert.equal(settlement.mock.callCount(), 5);
  assert.equal(existsSync(join(failureDir, 'assessment-10000.json')), false);
});
