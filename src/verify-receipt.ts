import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyReceipt } from './receipt-verification.js';

async function main() {
  const [bundlePath, publicKeyPath, ...extra] = process.argv.slice(2);
  if (!bundlePath || !publicKeyPath || extra.length) {
    throw new Error('Usage: npm run verify:receipt -- <receipt-bundle.json> <trusted-public-key.pem>');
  }
  const bundle: unknown = JSON.parse(readFileSync(bundlePath, 'utf8'));
  const signature = await verifyReceipt(bundle, createPublicKey(readFileSync(publicKeyPath)));
  console.log('Verified report hash, issuer signature, assessment memo, and 0.01 devnet USDC payment.');
  console.log(`Solana Explorer: https://explorer.solana.com/tx/${signature}?cluster=devnet`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
