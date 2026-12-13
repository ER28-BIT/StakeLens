import { createHash, sign, type KeyObject } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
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

export async function createDevnetPayment(payTo: string, signingKey: KeyObject, origin: string) {
  const facilitator = new HTTPFacilitatorClient({ url: facilitatorUrl, timeoutMs: 15_000 });
  const supported = await facilitator.getSupported();
  const feePayer = supported.kinds.find(kind =>
    kind.x402Version === 2 && kind.scheme === 'exact' && kind.network === network,
  )?.extra?.feePayer;
  if (typeof feePayer !== 'string') throw new Error('Facilitator does not support exact x402 v2 on Solana devnet');

  return async function settle(
    request: IncomingMessage,
    response: ServerResponse,
    mint: string,
    positionUsd: number,
    reportDigest: string,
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
        !payment.accepted || canonicalize(payment.accepted) !== canonicalize(requirements)) {
      return reject('Payment does not match this assessment');
    }
    const verified = await facilitator.verify(payment, requirements);
    if (!verified.isValid) return reject('Payment verification failed');
    const settled = await facilitator.settle(payment, requirements);
    if (!settled.success || settled.network !== network || !settled.transaction ||
        !settled.payer || settled.payer !== verified.payer ||
        (settled.amount !== undefined && settled.amount !== amount)) {
      return reject('Payment settlement failed');
    }
    const payload = {
      version: 'stakelens-payment-v1', network, asset, amount, payTo,
      payer: settled.payer, transaction: settled.transaction, mint, positionUsd, reportDigest,
    };
    const signature = sign(null, Buffer.from(canonicalize(payload)!), signingKey).toString('base64');
    response.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader(settled));
    return { payload, signature };
  };
}
