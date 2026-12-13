import { createHash, sign, type KeyObject } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getTransactionDecoder } from '@solana/kit';
import type { assess } from './assessment.js';
import type { openPaidStore } from './paid-store.js';
import canonicalize from 'canonicalize';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { HTTPFacilitatorClient } from '@x402/core/server';

export const network = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' as const;
export const asset = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const amount = '10000';
const facilitatorUrl = 'https://x402.org/facilitator';

export function assessmentMemo(mint: string, positionUsd: number): string {
  return createHash('sha256').update(JSON.stringify(['stakelens-v1', mint, positionUsd])).digest().subarray(0, 16).toString('base64url');
}

export async function createDevnetPayment(payTo: string, signingKey: KeyObject, origin: string,
  store: ReturnType<typeof openPaidStore>,
) {
  const facilitator = new HTTPFacilitatorClient({ url: facilitatorUrl, timeoutMs: 15_000 });
  const supported = await facilitator.getSupported();
  const feePayer = supported.kinds.find(kind =>
    kind.x402Version === 2 && kind.scheme === 'exact' && kind.network === network,
  )?.extra?.feePayer;
  if (typeof feePayer !== 'string') throw new Error('Facilitator does not support exact x402 v2 on Solana devnet');

  const active = new Map<string, Promise<void>>();
  return async function settle(
    request: IncomingMessage,
    response: ServerResponse,
    mint: string,
    positionUsd: number,
    assessRequest: () => ReturnType<typeof assess>,
  ) {
    const memo = assessmentMemo(mint, positionUsd);
    const url = new URL('/assessment', origin);
    url.searchParams.set('mint', mint);
    url.searchParams.set('positionUsd', String(positionUsd));
    const resource = { url: url.href, description: 'StakeLens exit assessment', mimeType: 'application/json' };
    const requirements = {
      scheme: 'exact', network, asset, amount, payTo, maxTimeoutSeconds: 60, extra: { feePayer, memo },
    };
    function reject(error: string) {
      response.setHeader('PAYMENT-REQUIRED', encodePaymentRequiredHeader({
        x402Version: 2, resource, accepts: [requirements], error,
      }));
      response.writeHead(402).end(JSON.stringify({ error }));
      return null;
    }
    const header = request.headers['payment-signature'];
    if (typeof header !== 'string') return reject('Payment required');
    let payment;
    try {
      payment = decodePaymentSignatureHeader(header);
    } catch {
      return reject('Invalid payment header');
    }
    if (payment?.x402Version !== 2 || payment.resource?.url !== resource.url ||
        !payment.accepted) {
      return reject('Payment does not match this assessment');
    }
    const transaction = payment.payload?.transaction;
    if (typeof transaction !== 'string' || transaction.length > 4096 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(transaction)) return reject('Invalid Solana transaction');
    let paymentKey: string;
    try {
      const wire = Buffer.from(transaction, 'base64');
      const decoded = getTransactionDecoder().decode(wire);
      paymentKey = createHash('sha256').update(Uint8Array.from(decoded.messageBytes)).digest('hex');
    } catch {
      return reject('Invalid Solana transaction');
    }

    function conflict(error: string) {
      response.writeHead(409).end(JSON.stringify({ error }));
    }
    function replay(): boolean {
      const saved = store.find(paymentKey);
      if (!saved) return false;
      if (saved.assessmentKey !== memo) {
        conflict('Payment is already bound to a different assessment');
      } else if (!saved.completed) {
        conflict('Payment outcome is pending reconciliation. Retry with the same payment authorization');
      } else {
        response.setHeader('PAYMENT-RESPONSE', saved.completed.responseHeader);
        response.writeHead(200).end(saved.completed.body);
      }
      return true;
    }

    while (active.has(paymentKey)) await active.get(paymentKey);
    // Authenticate replays below before revealing a stored result.
    if (store.find(paymentKey)) {
      if (!matchesAuthorization(paymentKey, transaction)) return reject('Payment authorization does not match');
      replay();
      return;
    }
    if (canonicalize(payment.accepted) !== canonicalize(requirements)) {
      return reject('Payment does not match this assessment');
    }
    let finished!: () => void;
    active.set(paymentKey, new Promise<void>(resolve => { finished = resolve; }));
    try {
      const verified = await facilitator.verify(payment, requirements);
      if (!verified.isValid) return reject('Payment verification failed');
      const result = await assessRequest();
      const authorization = authorizationDigest(transaction);
      const reserved = store.reserve(paymentKey, memo, JSON.stringify(result), authorization);
      if (!reserved) {
        if (!matchesAuthorization(paymentKey, transaction)) return reject('Payment authorization does not match');
        replay();
        return;
      }
      const settled = await facilitator.settle(payment, requirements);
      if (!settled.success || settled.network !== network || !settled.transaction ||
          !settled.payer || settled.payer !== verified.payer ||
          (settled.amount !== undefined && settled.amount !== amount)) {
        conflict('Payment outcome is pending reconciliation. Retry with the same payment authorization');
        return;
      }
      const payload = {
        version: 'stakelens-payment-v1', network, asset, amount, payTo,
        payer: settled.payer, transaction: settled.transaction, mint, positionUsd, reportDigest: result.receipt.digest,
      };
      const signature = sign(null, Buffer.from(canonicalize(payload)!), signingKey).toString('base64');
      store.complete(paymentKey, {
        body: JSON.stringify({ ...result, paymentReceipt: { payload, signature } }),
        responseHeader: encodePaymentResponseHeader(settled),
      });
      replay();
    } finally {
      active.delete(paymentKey);
      finished();
    }
  };

  function authorizationDigest(transaction: string) {
    return createHash('sha256').update(Buffer.from(transaction, 'base64')).digest('hex');
  }
  function matchesAuthorization(key: string, transaction: string) {
    return store.find(key)?.authorization === authorizationDigest(transaction);
  }
}
