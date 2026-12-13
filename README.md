# Solana Longtail Radar — StakeLens

StakeLens is a research API that estimates the cost of exiting a USD-sized position in a Solana liquid-staking token. Quotes in live mode are estimates for research. The only supported asset is JitoSOL, mint `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn`. In default fixture mode, its price ($100), pool, and execution quote are **invented local fixtures**, not CoinGecko or live market data.

The fixture quote multiplies the requested USD value by 0.99. The resulting proceeds **include fees**; do not subtract them again. Exit cost is `positionUsd - estimatedProceedsUsd`, and basis points are `exitCostUsd / positionUsd * 10,000`. The response records the market and quote sources and their inputs. The quote timestamp is when the fixture was evaluated, not a market-data timestamp. The constant ratio is illustrative and does not model real liquidity or changing price impact.

## Setup and demo

Requires Node.js 22.13.0 or later for built-in SQLite support. The fixture demo and tests run offline after installation. See [the environment template](.env.example) for live and paid modes. Export the selected variables before starting the server, or load a private local configuration with Node’s `--env-file` option.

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

## How CoinGecko API is used

Set `STAKELENS_DATA_MODE=live` and inject `COINGECKO_API_KEY` into the server
environment, then run `npm start`. Fixture mode is the default and works offline.

Data provided by [CoinGecko](https://www.coingecko.com/en/api). The report shows the live JitoSOL USD mark and a top pool from CoinGecko's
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

## How Solana is used

Raydium quotes a mainnet Solana route for the amount of JitoSOL being assessed. The API purchase uses x402 v2 on Solana devnet. Configure the optional paywall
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


## Long Tail hackathon build

The December build adds the StakeLens exit assessment, CoinGecko market context,
Raydium quotes, a Solana devnet x402 purchase flow, Ed25519 receipts, and durable
no-charge retries. The API and buyer CLI are the project demo.

### Recorded terminal output

The rehearsal used CoinGecko’s public [GeckoTerminal API](https://www.geckoterminal.com/)
for market data. The authenticated [CoinGecko Analyst smoke test](https://github.com/ER28-BIT/solana-longtail-radar/actions/runs/49137856004)
exercised the live HTTP assessment separately.

![Live JitoSOL assessment and Raydium quote](docs/demo/live-assessment.jpg)

![Verified payment receipt and no-charge retry](docs/demo/verified-retry.jpg)

[Confirmed devnet payment](https://explorer.solana.com/tx/4UJhQghnaCm6nrgJFTzoh5CSP3eZaH6gqW9EAfivdsyALL2nBGw6ifQC617svgjNJNWoRwYTnDpz4UCdEFVLZDL?cluster=devnet) · [Signed report and receipt](docs/demo/rehearsal.json) · [Receipt verification key](docs/demo/receipt-public.pem)

### Verify the paid report independently

With Node.js 22.13 or later, run:

```sh
npm ci
npm run build
npm run verify:receipt -- docs/demo/rehearsal.json docs/demo/receipt-public.pem
```

Use the issuer public key obtained from a trusted source. The verifier checks
the Ed25519 signature, report hash and request parameters, then independently
queries Solana devnet for the matching memo and USDC transfer. It verifies the
buyer, seller, mint and exact amount against the transaction and the token
balance changes. The command needs a network connection to devnet. It does not
require a wallet, CoinGecko key, running StakeLens server, or new payment.
