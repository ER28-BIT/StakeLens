import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openPaidStore } from './paid-store.js';
import { createApiServer } from './api.js';
import { isSolanaMint } from './assessment.js';
import { createDevnetPayment } from './payment.js';
import { coinGeckoProvider, raydiumProvider } from './live-providers.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');

const { STAKELENS_DEVNET_PAY_TO: payTo, STAKELENS_RECEIPT_PRIVATE_KEY_FILE: keyFile } = process.env;
let payment;
if (payTo !== undefined || keyFile !== undefined) {
  if (!payTo || !isSolanaMint(payTo) || !keyFile) {
    throw new Error('Set a devnet payee and an Ed25519 private key file to enable x402');
  }
  const key = createPrivateKey(readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Receipt key must be Ed25519');
  const store = openPaidStore(process.env.STAKELENS_PAID_DB ?? 'stakelens-paid.sqlite');
  payment = await createDevnetPayment(payTo, key, `http://127.0.0.1:${port}`, store);
}

const mode = process.env.STAKELENS_DATA_MODE ?? 'fixture';
if (mode !== 'fixture' && mode !== 'live') throw new Error('STAKELENS_DATA_MODE must be fixture or live');
const coinGeckoKey = process.env.COINGECKO_API_KEY?.trim();
if (mode === 'live' && !coinGeckoKey) throw new Error('COINGECKO_API_KEY is required in live mode');
const providers = mode === 'live' ? { market: coinGeckoProvider(coinGeckoKey!), quote: raydiumProvider() } : undefined;

createApiServer(payment, providers).listen(port, '127.0.0.1', () => {
  console.log(`StakeLens listening on http://127.0.0.1:${port}`);
});
