import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import canonicalize from 'canonicalize';
import { createKeyPairSignerFromBytes } from '@solana/kit';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { digestReport } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
import { amount, asset, assessmentMemo, network } from '../src/payment.js';

test('paid CLI rejects out-of-policy terms and gates output on the signed report and devnet status', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'stakelens-paid-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const buyer = generateKeyPairSync('ed25519');
  const receipt = generateKeyPairSync('ed25519');
  const untrusted = generateKeyPairSync('ed25519');
  const bytes = Buffer.concat([
    buyer.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32),
    buyer.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
  ]);
  const signer = await createKeyPairSignerFromBytes(bytes);
  const buyerFile = join(directory, 'buyer.json');
  const publicFile = join(directory, 'receipt.pem');
  writeFileSync(buyerFile, JSON.stringify([...bytes]), { mode: 0o600 });
  writeFileSync(publicFile, receipt.publicKey.export({ type: 'spki', format: 'pem' }));

  const positionUsd = 10000;
  const report = { tokenMint: JITOSOL_MINT, positionUsd, estimatedProceedsUsd: 9980 };
  const transaction = '1'.repeat(64);
  const payload = {
    version: 'stakelens-payment-v1', network, asset, amount, payTo: JITOSOL_MINT,
    payer: signer.address, transaction, mint: JITOSOL_MINT, positionUsd, reportDigest: digestReport(report),
  };
  const confirmed = { slot: 1, confirmations: 1, err: null, confirmationStatus: 'confirmed' };
  let scenario = 'valid';
  let rpcCalls = 0;
  let assessmentCalls = 0;
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST') {
      rpcCalls++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const rpc = JSON.parse(Buffer.concat(chunks).toString());
      if (scenario === 'policy') {
        assert.equal(rpc.method, 'getTransaction');
        assert.equal(rpc.params[0], transaction);
        const balance = (accountIndex: number, owner: string, units: string) =>
          ({ accountIndex, owner, mint: asset, uiTokenAmount: { amount: units } });
        response.end(JSON.stringify({
          jsonrpc: '2.0', id: rpc.id, result: {
            slot: 1,
            meta: {
              err: null,
              preTokenBalances: [balance(1, signer.address, amount), balance(2, JITOSOL_MINT, '0')],
              postTokenBalances: [balance(1, signer.address, '0'), balance(2, JITOSOL_MINT, amount)],
            },
            transaction: { signatures: [transaction], message: {
              accountKeys: [
                { pubkey: signer.address, signer: true },
                { pubkey: 'buyer-token-account', signer: false },
                { pubkey: 'seller-token-account', signer: false },
              ],
              instructions: [
                { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: assessmentMemo(JITOSOL_MINT, positionUsd) },
                { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', parsed: {
                  type: 'transferChecked', info: {
                    authority: signer.address, mint: asset,
                    source: 'buyer-token-account', destination: 'seller-token-account',
                    tokenAmount: { amount, decimals: 6 },
                  },
                } },
              ],
            } },
          },
        }));
        return;
      }
      assert.equal(rpc.method, 'getSignatureStatuses');
      assert.deepEqual(rpc.params[0], [transaction]);
      const status = scenario === 'missing' ? null : scenario === 'unconfirmed'
        ? { ...confirmed, confirmationStatus: 'processed' } : scenario === 'failed'
          ? { ...confirmed, err: 'AccountNotFound' } : confirmed;
      response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { context: { slot: 1 }, value: [status] } }));
      return;
    }

    assessmentCalls++;
    if (scenario === 'splits' || scenario === 'unknown-extra') {
      const extra = {
        feePayer: signer.address, memo: assessmentMemo(JITOSOL_MINT, positionUsd),
        ...(scenario === 'splits' ? { splits: [] } : { unexpected: true }),
      };
      response.setHeader('PAYMENT-REQUIRED', encodePaymentRequiredHeader({
        x402Version: 2, resource: { url: origin + request.url },
        accepts: [{ scheme: 'exact', network, asset, amount, payTo: JITOSOL_MINT, maxTimeoutSeconds: 60, extra }],
      }));
      response.writeHead(402).end('{}');
      return;
    }

    const key = scenario === 'untrusted' ? untrusted.privateKey : receipt.privateKey;
    const signature = sign(null, Buffer.from(canonicalize(payload)!), key).toString('base64');
    response.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader({ success: true, network, transaction }));
    response.end(JSON.stringify({
      report: scenario === 'altered' ? { ...report, positionUsd: 9999 } : report,
      paymentReceipt: { payload, signature },
    }));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const cli = fileURLToPath(new URL('../src/paid-cli.js', import.meta.url));
  const localOnly = `
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== ${JSON.stringify(origin)}) throw new Error('Unexpected external fetch');
      return originalFetch(input, init);
    };
  `;
  const run = (extra: string[] = []) => new Promise<{ code: number | string | null; stdout: string; stderr: string }>(resolve => {
    const env = {
      ...process.env, STAKELENS_DEVNET_RPC: origin, STAKELENS_DEVNET_BUYER_KEYPAIR_FILE: buyerFile,
      STAKELENS_DEVNET_PAY_TO: JITOSOL_MINT, STAKELENS_RECEIPT_PUBLIC_KEY_FILE: publicFile,
      STAKELENS_PAYMENT_RETRY_FILE: '',
    };
    execFile(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(localOnly),
      cli, JITOSOL_MINT, String(positionUsd), origin, ...extra], { env, timeout: 5000 }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code ?? null : 0, stdout, stderr }));
  });

  const valid = await run();
  assert.equal(valid.code, 0, valid.stderr);
  assert.match(valid.stdout, /Signed receipt verified/);
  assert.equal(rpcCalls, 1);
  for (const [name, error, expectedRpc] of [
    ['splits', /All payment requirements were filtered out/i, 0],
    ['unknown-extra', /All payment requirements were filtered out/i, 0],
    ['altered', /Signed payment receipt verification failed/, 0],
    ['untrusted', /Signed payment receipt verification failed/, 0],
    ['unconfirmed', /devnet settlement is unconfirmed/, 1],
    ['missing', /devnet settlement is unconfirmed/, 1],
    ['failed', /Devnet settlement failed/, 1],
  ] as const) {
    scenario = name;
    rpcCalls = assessmentCalls = 0;
    const result = await run();
    assert.equal(result.code, 1, name);
    assert.equal(result.stdout, '', name);
    assert.match(result.stderr, error, name);
    assert.equal(rpcCalls, expectedRpc, name);
    assert.equal(assessmentCalls, 1, name);
  }

  scenario = 'policy';
  rpcCalls = assessmentCalls = 0;
  const policy = await run(['--max-exit-bps', '20']);
  assert.equal(policy.code, 0, policy.stderr);
  assert.match(policy.stdout, /"outcome": "within_limit"/);
  assert.equal(rpcCalls, 1);
  assert.equal(assessmentCalls, 1);
});
