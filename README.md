# Solana Longtail Radar — StakeLens

StakeLens is a fixture-backed research API that estimates the cost of exiting a USD-sized position in a Solana liquid-staking token. It is not a live quote or trading advice. The only supported asset is JitoSOL, mint `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn`. Its price ($100), pool, and execution quote are **invented local fixtures**, not CoinGecko or live market data.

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

## Next milestone

Replace the fixture asset/pool provider with a live CoinGecko adapter and the fixture quote provider with a dedicated size-specific execution-quote adapter, then link one Solana devnet x402 v2 payment to the report receipt. [Measure-2wice/time-lock](https://github.com/Measure-2wice/time-lock) is the planned integration for scheduled disclosure. There are no cross-repository dependencies in this milestone; live integrations, payments, NFT minting, Timelock implementation, dashboards, and partner integrations are deferred.

## x402 v2 devnet demonstration

The default local fixture flow remains available. Configure the optional paywall
for a disposable devnet buyer and a devnet seller wallet with an existing USDC
associated token account. The buyer needs at least 0.01 devnet USDC from the
Circle faucet. The public x402 facilitator sponsors transaction fees. The demo
charges 0.01 devnet USDC per assessment; the report still uses fixture data.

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
reports the transaction confirmed or finalized. Durable retry and recovery
behavior is tracked separately in issue #4.
