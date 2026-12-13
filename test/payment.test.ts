import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import canonicalize from 'canonicalize';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { createApiServer } from '../src/api.js';
import { digestReport } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
import { openPaidStore } from '../src/paid-store.js';
import { assessmentMemo, createDevnetPayment, network } from '../src/payment.js';

test('binds a verified settlement to the exact assessment and signs the report digest', async t => {
  const signer = generateKeyPairSync('ed25519');
  t.mock.method(HTTPFacilitatorClient.prototype, 'getSupported', async () => ({
    kinds: [{ x402Version: 2, scheme: 'exact', network, extra: { feePayer: 'test-fee-payer' } }],
  }));
  const verification = t.mock.method(HTTPFacilitatorClient.prototype, 'verify', async () => ({
    isValid: true, payer: 'test-payer',
  }));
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
  const server = createApiServer(payment).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const url = new URL(`http://127.0.0.1:${address.port}/assessment?mint=${JITOSOL_MINT}&positionUsd=1e4`);
  const challenge = await fetch(url);
  assert.equal(challenge.status, 402);
  const { resource, accepts: [accepted] } = decodePaymentRequiredHeader(challenge.headers.get('PAYMENT-REQUIRED')!);
  assert.equal(accepted.extra.memo, assessmentMemo(JITOSOL_MINT, 10000));
  const headers = { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader({
    x402Version: 2, resource, accepted, payload: { transaction: Buffer.from([0, 1, 2, 3]).toString('base64') },
  }) };
  const changed = new URL(url);
  changed.searchParams.set('positionUsd', '10001');
  assert.equal((await fetch(changed, { headers })).status, 402);
  assert.equal(verification.mock.callCount(), 0);
  assert.equal(settlement.mock.callCount(), 0);

  const [paid, concurrent] = await Promise.all([fetch(url, { headers }), fetch(url, { headers })]);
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
    payload: { transaction: Buffer.from([0, 1, 2, 3]).toString('base64') },
  }) } });
  assert.equal(reuse.status, 409);
  assert.equal(settlement.mock.callCount(), 1);
});
