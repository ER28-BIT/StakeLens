import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import canonicalize from 'canonicalize';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { createApiServer } from '../src/api.js';
import { digestReport } from '../src/assessment.js';
import { JITOSOL_MINT } from '../src/fixtures.js';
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
  const payment = await createDevnetPayment('test-payee', signer.privateKey, 'http://127.0.0.1:3000');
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
    x402Version: 2, resource, accepted, payload: { transaction: 'test-payload' },
  }) };
  const changed = new URL(url);
  changed.searchParams.set('positionUsd', '10001');
  assert.equal((await fetch(changed, { headers })).status, 402);
  assert.equal(verification.mock.callCount(), 0);
  assert.equal(settlement.mock.callCount(), 0);

  const paid = await fetch(url, { headers });
  assert.equal(paid.status, 200);
  const { report, paymentReceipt: { payload, signature } } = await paid.json();
  assert.equal(payload.transaction, 'test-signature');
  assert.equal(payload.positionUsd, 10000);
  assert.equal(payload.reportDigest, digestReport(report));
  assert.ok(verify(null, Buffer.from(canonicalize(payload)!), signer.publicKey, Buffer.from(signature, 'base64')));
  assert.equal(settlement.mock.callCount(), 1);
});
