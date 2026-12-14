import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import {
  address, appendTransactionMessageInstruction, blockhash, createTransactionMessage,
  generateKeyPairSigner, getBase64EncodedWireTransaction, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from '@solana/kit';
import test from 'node:test';
import canonicalize from 'canonicalize';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { createApiServer } from '../src/api.js';
import { digestReport } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
import { openPaidStore } from '../src/paid-store.js';
import { assessmentMemo, createDevnetPayment, network } from '../src/payment.js';

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(release => { resolve = release; });
  return { promise, resolve };
}

test('binds a verified settlement to the exact assessment and signs the report digest', { timeout: 10_000 }, async t => {
  const signer = generateKeyPairSync('ed25519');
  t.mock.method(HTTPFacilitatorClient.prototype, 'getSupported', async () => ({
    kinds: [{ x402Version: 2, scheme: 'exact', network, extra: { feePayer: 'test-fee-payer' } }],
  }));
  const verificationStarted = barrier();
  const releaseVerification = barrier();
  t.after(() => releaseVerification.resolve());
  const verification = t.mock.method(HTTPFacilitatorClient.prototype, 'verify', async () => {
    verificationStarted.resolve();
    await releaseVerification.promise;
    return { isValid: true, payer: 'test-payer' };
  });
  const settlement = t.mock.method(HTTPFacilitatorClient.prototype, 'settle', async () => ({
    success: true, network, payer: 'test-payer', transaction: 'test-signature',
  }));
  const directory = mkdtempSync(join(tmpdir(), 'stakelens-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'paid.sqlite');
  const makePayment = (store: ReturnType<typeof openPaidStore>) =>
    createDevnetPayment('test-payee', signer.privateKey, 'http://127.0.0.1:3000', store);
  const store = openPaidStore(path);
  const payment = await makePayment(store);
  const overlappingRequest = barrier();
  let paidRequests = 0;
  const server = createApiServer((...args) => {
    const result = payment(...args);
    if (args[0].headers['payment-signature'] && args[3] === 10000 && ++paidRequests === 2) {
      overlappingRequest.resolve();
    }
    return result;
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const serverAddress = server.address();
  assert.ok(serverAddress && typeof serverAddress !== 'string');

  const url = new URL(`http://127.0.0.1:${serverAddress.port}/assessment?mint=${JITOSOL_MINT}&positionUsd=1e4`);
  for (const mint of ['invalid-mint', '11111111111111111111111111111111']) {
    const invalid = new URL(url);
    invalid.searchParams.set('mint', mint);
    const response = await fetch(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.has('PAYMENT-REQUIRED'), false);
  }
  const challenge = await fetch(url);
  assert.equal(challenge.status, 402);
  const { resource, accepts: [accepted] } = decodePaymentRequiredHeader(challenge.headers.get('PAYMENT-REQUIRED')!);
  assert.equal(accepted.extra.memo, assessmentMemo(JITOSOL_MINT, 10000));
  const payer = await generateKeyPairSigner();
  const message = setTransactionMessageLifetimeUsingBlockhash(
    { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 1n },
    setTransactionMessageFeePayerSigner(payer, createTransactionMessage({ version: 0 })),
  );
  const signedTransaction = await signTransactionMessageWithSigners(appendTransactionMessageInstruction({
    programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    data: Buffer.from(assessmentMemo(JITOSOL_MINT, 10000)),
  }, message));
  const transaction = getBase64EncodedWireTransaction(signedTransaction);
  const headers = { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader({
    x402Version: 2, resource, accepted, payload: { transaction },
  }) };
  const changed = new URL(url);
  changed.searchParams.set('positionUsd', '10001');
  assert.equal((await fetch(changed, { headers })).status, 402);
  assert.equal(verification.mock.callCount(), 0);
  assert.equal(settlement.mock.callCount(), 0);

  const firstRequest = fetch(url, { headers });
  await verificationStarted.promise;
  const secondRequest = fetch(url, { headers });
  try {
    await overlappingRequest.promise;
    assert.equal(verification.mock.callCount(), 1);
    assert.equal(settlement.mock.callCount(), 0);
  } finally {
    releaseVerification.resolve();
  }
  const [paid, concurrent] = await Promise.all([firstRequest, secondRequest]);
  assert.equal(verification.mock.callCount(), 1);
  assert.equal(concurrent.status, 200);
  const original = await paid.text();
  assert.equal(await concurrent.text(), original);
  assert.equal(paid.status, 200);
  const { report, paymentReceipt: { payload, signature } } = JSON.parse(original);
  assert.equal(payload.transaction, 'test-signature');
  assert.equal(payload.positionUsd, 10000);
  assert.equal(payload.reportDigest, digestReport(report));
  assert.ok(verify(null, Buffer.from(canonicalize(payload)!), signer.publicKey, Buffer.from(signature, 'base64')));
  assert.equal(settlement.mock.callCount(), 1);
  store.close();
  const reopened = openPaidStore(path);
  t.after(() => reopened.close());
  const restarted = createApiServer(await makePayment(reopened)).listen(0, '127.0.0.1');
  t.after(() => restarted.close());
  await once(restarted, 'listening');
  const restartedAddress = restarted.address();
  assert.ok(restartedAddress && typeof restartedAddress !== 'string');
  url.port = String(restartedAddress.port);
  const retry = await fetch(url, { headers });
  assert.equal(retry.status, 200);
  assert.equal(await retry.text(), original);
  assert.equal(retry.headers.get('payment-response'), paid.headers.get('payment-response'));
  assert.equal(settlement.mock.callCount(), 1);

  const reusedResource = { ...resource, url: resource.url.replace('10000', '10001') };
  url.searchParams.set('positionUsd', '10001');
  const reuse = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader({
    x402Version: 2, resource: reusedResource,
    accepted: { ...accepted, extra: { ...accepted.extra, memo: assessmentMemo(JITOSOL_MINT, 10001) } },
    payload: { transaction },
  }) } });
  assert.equal(reuse.status, 409);
  assert.equal(settlement.mock.callCount(), 1);

  // Simulate losing the process after settlement succeeds but before SQLite saves the response.
  const interruptedPath = join(directory, 'interrupted.sqlite');
  const interruptedStore = openPaidStore(interruptedPath);
  const interruptSave = t.mock.method(interruptedStore, 'complete', () => {
    assert.equal(settlement.mock.callCount(), 2);
    throw new Error('Simulated interruption before saving payment result');
  });
  const startPaymentServer = async (store: ReturnType<typeof openPaidStore>) => {
    const server = createApiServer(await makePayment(store)).listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = new URL(url);
    endpoint.port = String(address.port);
    endpoint.searchParams.set('positionUsd', '10000');
    return endpoint;
  };

  const interrupted = await fetch(await startPaymentServer(interruptedStore), { headers });
  assert.equal(interrupted.status, 500);
  await interrupted.text();
  assert.equal(interruptSave.mock.callCount(), 1);
  interruptedStore.close();

  const recoveredStore = openPaidStore(interruptedPath);
  t.after(() => recoveredStore.close());
  const pending = await fetch(await startPaymentServer(recoveredStore), { headers });
  assert.equal(pending.status, 409);
  assert.match(await pending.text(), /pending reconciliation/);
  assert.equal(pending.headers.has('payment-response'), false);
  assert.equal(settlement.mock.callCount(), 2);

});
