import { createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { evaluateExit, parseMaxExitBps } from './exit-policy.js';
import { devnetRpcUrl, verifyReceipt } from './receipt-verification.js';
import canonicalize from 'canonicalize';
import { createKeyPairSignerFromBytes, createSolanaRpc } from '@solana/kit';
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { ExactSvmScheme } from '@x402/svm/exact/client';
import { digestReport, parsePositionUsd } from './assessment.js';
import { amount, asset, assessmentMemo, network } from './payment.js';

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { 'max-exit-bps': { type: 'string' }, json: { type: 'boolean' } },
  });
  const [mint, position, baseUrl = 'http://127.0.0.1:3000'] = positionals;
  const maxExitBps = values['max-exit-bps'] === undefined ? undefined : parseMaxExitBps(values['max-exit-bps']);
  const { STAKELENS_DEVNET_BUYER_KEYPAIR_FILE: keyFile, STAKELENS_DEVNET_PAY_TO: payTo,
    STAKELENS_RECEIPT_PUBLIC_KEY_FILE: publicKeyFile } = process.env;
  if (positionals.length > 3 || !mint || !position || !keyFile || !payTo || !publicKeyFile) {
    throw new Error('Supply mint, USD position, and configured devnet buyer, payee and receipt public key');
  }
  const positionUsd = parsePositionUsd(position);
  const publicKey = createPublicKey(readFileSync(publicKeyFile));
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Receipt public key must be Ed25519');
  const signer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(keyFile, 'utf8'))));
  const url = new URL('/assessment', baseUrl);
  url.searchParams.set('mint', mint);
  url.searchParams.set('positionUsd', String(positionUsd));
  const client = new x402Client().register(network, new ExactSvmScheme(signer));
  const acceptsTerms = (version: number, requirement: PaymentRequirements) =>
    version === 2 && requirement.network === network && requirement.scheme === 'exact' &&
    requirement.asset === asset && requirement.amount === amount && requirement.payTo === payTo &&
    requirement.extra.memo === assessmentMemo(mint, positionUsd) &&
    typeof requirement.extra.feePayer === 'string' &&
    // Only the single-payee terms emitted by StakeLens may reach the signer.
    Object.keys(requirement.extra).every(key => key === 'memo' || key === 'feePayer');
  client.registerPolicy((version, requirements) => requirements.filter(requirement => acceptsTerms(version, requirement)));
  const retryFile = process.env.STAKELENS_PAYMENT_RETRY_FILE;
  const options = { signal: AbortSignal.timeout(60_000) };
  let response: Response;
  if (retryFile && existsSync(retryFile)) {
    const saved = JSON.parse(readFileSync(retryFile, 'utf8'));
    if (saved.url !== url.href || typeof saved.authorization !== 'string') {
      throw new Error('Retry file belongs to a different assessment');
    }
    const payment = decodePaymentSignatureHeader(saved.authorization);
    if (payment.resource?.url !== url.href || !payment.accepted || !acceptsTerms(payment.x402Version, payment.accepted)) {
      throw new Error('Saved payment authorization violates the single-payee policy');
    }
    response = await fetch(url, { ...options, headers: { 'PAYMENT-SIGNATURE': saved.authorization } });
  } else {
    const rememberAuthorization: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const authorization = request.headers.get('PAYMENT-SIGNATURE');
      if (retryFile && authorization) {
        writeFileSync(retryFile, JSON.stringify({ url: url.href, authorization }), { mode: 0o600, flag: 'wx', flush: true });
      }
      return fetch(request);
    };
    response = await wrapFetchWithPayment(rememberAuthorization, client)(url, options);
  }
  if (!response.ok) throw new Error(`Paid assessment failed (HTTP ${response.status})`);
  const header = response.headers.get('PAYMENT-RESPONSE');
  if (!header) throw new Error('Missing facilitator settlement receipt');
  const settlement = decodePaymentResponseHeader(header);
  const { report, paymentReceipt } = await response.json();
  const payload = paymentReceipt?.payload;
  const expected = {
    version: 'stakelens-payment-v1', network, asset, amount, payTo, payer: signer.address,
    transaction: settlement.transaction, mint, positionUsd, reportDigest: digestReport(report),
  };
  if (!settlement.success || settlement.network !== network || !settlement.transaction ||
      canonicalize(payload) !== canonicalize(expected) ||
      typeof paymentReceipt.signature !== 'string' ||
      !verify(null, Buffer.from(canonicalize(expected)!), publicKey, Buffer.from(paymentReceipt.signature, 'base64'))) {
    throw new Error('Signed payment receipt verification failed');
  }

  const signature = settlement.transaction;
  if (maxExitBps !== undefined) {
    await verifyReceipt({ report, paymentReceipt }, publicKey);
    const decision = evaluateExit(positionUsd, report.estimatedProceedsUsd, maxExitBps);
    console.log(JSON.stringify({
      decision: {
        ...decision, maxExitBps, positionUsd, estimatedProceedsUsd: report.estimatedProceedsUsd,
        marketPriceUsd: report.market?.asset?.priceUsd, marketSource: report.market?.source,
        quoteSource: report.quote?.source,
        receiptUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      },
      report, paymentReceipt,
    }, null, 2));
  } else {
    const rpc = createSolanaRpc(devnetRpcUrl);
    const transaction = signature as Parameters<typeof rpc.getSignatureStatuses>[0][number];
    const { value: [status] } = await rpc.getSignatureStatuses([transaction], { searchTransactionHistory: true }).send();
    if (status?.err) throw new Error(`Devnet settlement failed: ${signature}`);
    if (!status || !['confirmed', 'finalized'].includes(status.confirmationStatus ?? '')) {
      throw new Error(`Receipt signature is valid, but devnet settlement is unconfirmed: ${signature}`);
    }
    console.log(JSON.stringify({ report, paymentReceipt }, null, 2));
  }
  if (!values.json) console.log(`Signed receipt verified. Devnet transaction: ${signature}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
