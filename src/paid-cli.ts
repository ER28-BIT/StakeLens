import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import canonicalize from 'canonicalize';
import { createKeyPairSignerFromBytes, createSolanaRpc } from '@solana/kit';
import { decodePaymentResponseHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { ExactSvmScheme } from '@x402/svm/exact/client';
import { digestReport, parsePositionUsd } from './assessment.js';
import { amount, asset, assessmentMemo, network } from './payment.js';

async function main() {
  const [mint, position, baseUrl = 'http://127.0.0.1:3000'] = process.argv.slice(2);
  const { STAKELENS_DEVNET_BUYER_KEYPAIR_FILE: keyFile, STAKELENS_DEVNET_PAY_TO: payTo,
    STAKELENS_RECEIPT_PUBLIC_KEY_FILE: publicKeyFile } = process.env;
  if (!mint || !position || !keyFile || !payTo || !publicKeyFile) {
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
  const response = await wrapFetchWithPayment(fetch, client)(url, { signal: AbortSignal.timeout(60_000) });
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

  const rpc = createSolanaRpc(process.env.STAKELENS_DEVNET_RPC ?? 'https://api.devnet.solana.com');
  const signature = settlement.transaction as Parameters<typeof rpc.getSignatureStatuses>[0][number];
  const { value: [status] } = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send();
  if (status?.err) throw new Error(`Devnet settlement failed: ${signature}`);
  if (!status || !['confirmed', 'finalized'].includes(status.confirmationStatus ?? '')) {
    throw new Error(`Receipt signature is valid, but devnet settlement is unconfirmed: ${signature}`);
  }
  console.log(JSON.stringify({ report, paymentReceipt }, null, 2));
  console.log(`Signed receipt verified. Devnet transaction: ${signature}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
