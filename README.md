# Solana Longtail Radar — StakeLens

StakeLens is a research API that estimates the cost of exiting a USD-sized position in a Solana liquid-staking token. It is not a live quote or trading advice. The only supported asset is JitoSOL, mint `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn`. In default fixture mode, its price ($100), pool, and execution quote are **invented local fixtures**, not CoinGecko or live market data.

The fixture quote multiplies the requested USD value by 0.99. The resulting proceeds **include fees**; do not subtract them again. Exit cost is `positionUsd - estimatedProceedsUsd`, and basis points are `exitCostUsd / positionUsd * 10,000`. The response records the market and quote sources and their inputs. The quote timestamp is when the fixture was evaluated, not a market-data timestamp. The constant ratio is illustrative and does not model real liquidity or changing price impact.

## Setup and demo

Requires Node.js 22 or later. After installation, the demo and tests make no external API calls or require credentials.

```sh
npm ci
npm test
npm run build
npm start
```

In another terminal:

```sh
curl 'http://127.0.0.1:3000/assessment?mint=J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn&positionUsd=10000'
npm run cli -- J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn 10000
```

The API accepts exactly one base58-encoded 32-byte `mint` and one positive finite `positionUsd`. Invalid inputs and unsupported assets return HTTP 400 with a JSON error. Set `PORT` before `npm start` to change the default port (3000); pass a base URL as an optional third CLI argument.

## Receipt

The response contains a `report` and a separate `receipt`. The receipt is the lowercase hexadecimal SHA-256 digest of the UTF-8 bytes of the report canonicalized using RFC 8785 JSON Canonicalization. The CLI independently recomputes it and exits nonzero on verification failure. This is an **integrity check**, not proof of identity, authenticity, payment, or the accuracy of the underlying data.

## Live market and quote mode

Set `STAKELENS_DATA_MODE=live` and inject `COINGECKO_API_KEY` into the server
environment, then run `npm start`. Fixture mode is the default and works offline.

The report shows the live JitoSOL USD mark and a top pool from CoinGecko's
Onchain API, with endpoint URLs and fetch time. The market pool is context.
Raydium chooses the execution route independently. StakeLens divides the
requested USD value by CoinGecko's mark, rounds down to JitoSOL atomic units,
and requests an ExactIn mainnet JitoSOL-to-USDC quote from Raydium.

Estimated proceeds use Raydium's expected output and assume USDC is worth
USD 1. Pool fees are included in that output. Solana gas and priority fees are
excluded. The report separately exposes the minimum output at 50 bps slippage,
the quote fetch time, and the route pool addresses. A negative estimated cost
means the quote exceeds the CoinGecko mark for the requested position.
Live-mode provider errors return HTTP 502. No swap is submitted.

## x402 v2 devnet demonstration

The default local fixture flow remains available. Configure the optional paywall
for a disposable devnet buyer and a devnet seller wallet with an existing USDC
associated token account. The buyer needs at least 0.01 devnet USDC from the
Circle faucet. The public x402 facilitator sponsors transaction fees. The demo
charges 0.01 devnet USDC per assessment; the report uses the selected data mode.

Generate a separate application signing key in a private directory outside the
checkout, and distribute only its public key to the buyer:

```sh
umask 077
openssl genpkey -algorithm ED25519 -out /private/path/receipt-key.pem
openssl pkey -in /private/path/receipt-key.pem -pubout -out /private/path/receipt-public.pem
```

Start the server with `STAKELENS_DEVNET_PAY_TO` (seller wallet address) and
`STAKELENS_RECEIPT_PRIVATE_KEY_FILE` (PEM file). On the client set
`STAKELENS_DEVNET_PAY_TO`, `STAKELENS_DEVNET_BUYER_KEYPAIR_FILE` (Solana CLI JSON
keypair), and `STAKELENS_RECEIPT_PUBLIC_KEY_FILE` (trusted public PEM).

```sh
npm ci
npm run build
npm start
# In the client's terminal:
npm run cli:paid -- J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn 10000
```

The payment transaction memo commits to the normalized mint and position. The
Ed25519 receipt binds that assessment and its report digest to the settlement
signature, payer, payee, network, asset, and amount. The client checks the
receipt against the independently configured public key and checks that devnet
reports the transaction confirmed or finalized. Paid mode uses SQLite for a durable payment ledger. Set
`STAKELENS_PAID_DB` to an absolute path on a persistent, private volume when
deploying. The default is `stakelens-paid.sqlite` in the working directory.

Set `STAKELENS_PAYMENT_RETRY_FILE` to a new file inside a private directory
before invoking `cli:paid`. The CLI saves the original authorization before
sending it. Run the identical command with the same file to retrieve the original
report, signed receipt, and payment response after a dropped response or server
restart. Use a different file for a new purchase. The retry file is a bearer
credential and should stay outside the checkout.

The server reserves each transaction message before settlement and commits the
original response before sending it. If settlement may have started but its
outcome was never recorded, the reservation is held for reconciliation and further
attempts return HTTP 409. This avoids a second settlement attempt while the prior
outcome is unknown. Automated reconciliation of those ambiguous outcomes is not
included.
