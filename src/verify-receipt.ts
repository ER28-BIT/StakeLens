import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import canonicalize from 'canonicalize';
import { digestReport, isSolanaMint } from './assessment.js';
import { amount, asset, assessmentMemo, network } from './payment.js';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const DEVNET = 'https://api.devnet.solana.com';

type TokenBalance = {
  accountIndex: number;
  owner: string;
  mint: string;
  uiTokenAmount: { amount: string };
};

type ParsedTransfer = {
  type: string;
  info?: {
    authority: string;
    mint: string;
    source: string;
    destination: string;
    tokenAmount?: { amount: string; decimals: number };
  };
};

type ConfirmedTransaction = {
  slot: number;
  meta: { err: unknown; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] } | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: { pubkey: string; signer: boolean }[];
      instructions: { programId: string; parsed?: string | ParsedTransfer }[];
    };
  };
};

async function main() {
  const [bundlePath, publicKeyPath, ...extra] = process.argv.slice(2);
  if (!bundlePath || !publicKeyPath || extra.length) {
    throw new Error('Usage: npm run verify:receipt -- <receipt-bundle.json> <trusted-public-key.pem>');
  }
  const { report, paymentReceipt } = JSON.parse(readFileSync(bundlePath, 'utf8'));
  const publicKey = createPublicKey(readFileSync(publicKeyPath));
  const payload = paymentReceipt?.payload;
  if (publicKey.asymmetricKeyType !== 'ed25519' || !payload ||
      typeof paymentReceipt.signature !== 'string' ||
      !verify(null, Buffer.from(canonicalize(payload)!), publicKey, Buffer.from(paymentReceipt.signature, 'base64'))) {
    throw new Error('Receipt signature verification failed');
  }
  if (payload.version !== 'stakelens-payment-v1' || payload.network !== network ||
      payload.asset !== asset || payload.amount !== amount ||
      ![payload.payer, payload.payTo, payload.mint].every(value => typeof value === 'string' && isSolanaMint(value)) ||
      payload.payer === payload.payTo || typeof payload.transaction !== 'string' ||
      !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(payload.transaction) ||
      !Number.isFinite(payload.positionUsd) || payload.positionUsd <= 0) {
    throw new Error('Receipt payment terms are invalid');
  }
  if (!report || report.tokenMint !== payload.mint || report.positionUsd !== payload.positionUsd ||
      digestReport(report) !== payload.reportDigest) {
    throw new Error('Report does not match the signed receipt');
  }

  const response = await fetch(DEVNET, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getTransaction',
      params: [payload.transaction, { commitment: 'confirmed', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Devnet RPC returned HTTP ${response.status}`);
  const { result, error } = await response.json() as { result?: ConfirmedTransaction | null; error?: unknown };
  if (error || !result?.meta || result.meta.err !== null || result.transaction.signatures[0] !== payload.transaction) {
    throw new Error('Devnet transaction is unavailable, unconfirmed, or failed');
  }
  const { accountKeys, instructions } = result.transaction.message;
  const memo = assessmentMemo(payload.mint, payload.positionUsd);
  if (!instructions.some(ix => ix.programId === MEMO_PROGRAM && ix.parsed === memo) ||
      !accountKeys.some(key => key.signer && key.pubkey === payload.payer)) {
    throw new Error('Devnet transaction does not match the assessment memo and buyer');
  }

  const matchesTransfer = instructions.filter(ix => {
    const parsed = ix.parsed;
    if (ix.programId !== TOKEN_PROGRAM || typeof parsed !== 'object' || parsed.type !== 'transferChecked') return false;
    const info = parsed.info;
    if (!info || info.authority !== payload.payer || info.mint !== asset ||
        info.tokenAmount?.amount !== amount || info.tokenAmount.decimals !== 6) return false;
    const hasDelta = (account: string, owner: string, delta: bigint) => {
      const accountIndex = accountKeys.findIndex(key => key.pubkey === account);
      const matches = (balance: TokenBalance) =>
        accountIndex >= 0 && balance.accountIndex === accountIndex && balance.mint === asset && balance.owner === owner;
      const before = result.meta?.preTokenBalances?.find(matches);
      const after = result.meta?.postTokenBalances?.find(matches);
      return !!before && !!after && BigInt(after.uiTokenAmount.amount) - BigInt(before.uiTokenAmount.amount) === delta;
    };
    return hasDelta(info.source, payload.payer, -BigInt(amount)) &&
      hasDelta(info.destination, payload.payTo, BigInt(amount));
  });
  if (matchesTransfer.length !== 1) throw new Error('Devnet transaction does not match the signed USDC payment');

  console.log('Verified report hash, issuer signature, assessment memo, and 0.01 devnet USDC payment.');
  console.log(`Solana Explorer: https://explorer.solana.com/tx/${payload.transaction}?cluster=devnet`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
