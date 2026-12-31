# StakeLens — Solana liquid staking intelligence for autonomous AI agents

**How much slippage could a $40,000 JitoSOL sale incur?** StakeLens estimates exit costs by position size so a wallet, treasury bot or rebalancing agent can flag a risky sale before requesting an executable quote. The same API covers other Solana tokens.

**Pay per request with x402.** A live exit estimate costs 0.02 USDC on Base or Solana at the time of writing. Check the current offer before paying.

[Try the free synthetic SOL report](https://stakelens-billing.onrender.com/research/v1/public/exit/sample) · [Inspect the JitoSOL offer without paying](https://stakelens-billing.onrender.com/research/v1/public/exit?mint=J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn&positionUsd=40000) · [Discover resources](https://stakelens-billing.onrender.com/.well-known/x402.json)

### Example agent workflow

1. Read the free sample to test your parser. Its illustrative $2,500 SOL sale has `report.exit.estSlippagePct` of 0.4975, or 49.75 basis points.
2. Request the offer for the actual mint and USD size. Only authorize a paid retry through an x402 client if the network, recipient and price match your policy.
3. Check the report timestamp and confidence. For an example 50 basis point limit, flag estimates above 0.50% for review. Obtain a fresh executable quote before any trade.

## Hosted research for agents

Connect a Streamable HTTP MCP client to [the hosted endpoint](https://stakelens-billing.onrender.com/mcp) or inspect the [OpenAPI document](https://stakelens-billing.onrender.com/openapi.json). The two tools below return unpaid x402 terms. Your own client decides whether to authorize a purchase. Never submit wallet secrets or payment signatures to MCP.

| Buyer question | MCP tool | Research purchase |
| --- | --- | --- |
| How much slippage might I face selling this position? | `estimate_exit_slippage` with a Solana mint and `positionUsd` | 0.02 USDC for top-pool analysis |
| How much SOL does $1,000 represent? | `get_position_sizing_offer` | 0.05 USDC for reference sizing with a signed receipt |

For example, probe a $40,000 JitoSOL position without payment.

```sh
curl -i 'https://stakelens-billing.onrender.com/research/v1/public/exit?mint=J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn&positionUsd=40000'
```

Check the live HTTP 402 offer for current Solana or Base mainnet USDC terms. The slippage estimate uses a constant-product model. It excludes routing, network fees and execution guarantees. Prices can change. No trade is placed.

## Original JitoSOL demo and devnet workflow

The instructions below describe the demo in this repository. Its devnet payments are separate from the hosted offers above.

StakeLens is a research API for estimating the proceeds from selling a USD-sized JitoSOL position. **Live mode uses CoinGecko Onchain API data for the JitoSOL USD price and top-pool context, and Raydium for a size-specific JitoSOL-to-USDC quote.** The report records the sources, fetch times, and expected proceeds. No swap is submitted.

![StakeLens held a $10,000 JitoSOL exit for review because its estimated cost of $31.88 exceeded the $20 limit.](docs/demo/exit-decision.webp)

## Run with live data

Requires Node.js 22.13.0 or later. Install and build the project:

```sh
npm ci
npm run build
```

Set `STAKELENS_DATA_MODE=live` and inject your CoinGecko Analyst API key as `COINGECKO_API_KEY` in the server environment. See [the environment template](.env.example). Start the server with `npm start`.

In another terminal, request a $10,000 JitoSOL assessment:

```sh
npm run cli -- J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn 10000
```

The API accepts one base58-encoded 32-byte `mint` and one positive finite `positionUsd` at `GET /assessment`. JitoSOL is the supported asset. Invalid or unsupported inputs return HTTP 400. Set `PORT` before starting the server to change the default (3000), and pass the matching base URL as the CLI's optional third argument.

## Offline demo (no API key required)

For local evaluation, start the server with `STAKELENS_DATA_MODE=fixture npm start` and run the same CLI command. This is also the default when the mode is unset. The fixture uses a fixed $100 JitoSOL price, a sample pool, and simulated net proceeds equal to 99% of the requested position. It makes no market-data or quote requests. Run `npm test` for the offline test suite.

## Receipt

The response contains a `report` and a separate `receipt`. The receipt is the lowercase hexadecimal SHA-256 digest of the UTF-8 bytes of the report canonicalized using RFC 8785 JSON Canonicalization. The CLI independently recomputes it and exits nonzero on verification failure. This is an **integrity check**, not proof of identity, authenticity, payment, or the accuracy of the underlying data.

## How CoinGecko API is used

Data provided by [CoinGecko](https://www.coingecko.com/en/api). The [live providers](src/live-providers.ts) use the following GET requests. CoinGecko paths are relative to `https://pro-api.coingecko.com/api/v3`. Replace `{mint}` with the JitoSOL mint.

| Input | Provider and path | How StakeLens uses it |
| --- | --- | --- |
| USD price | CoinGecko `/onchain/simple/networks/solana/token_price/{mint}` | Divide the USD position by the price in `token_prices[mint]` and round down to whole atomic units of JitoSOL. |
| Pool context | CoinGecko `/onchain/networks/solana/tokens/{mint}/pools` | Display the first pool’s name and address. Raydium selects its route independently. |
| Estimated proceeds | Raydium `https://transaction-v1.raydium.io/compute/swap-base-in` | Request a Solana mainnet ExactIn quote for that amount of JitoSOL in USDC. |

The buyer pays for research via x402 on Solana devnet. StakeLens signs the receipt linking the payment to the report. The buyer verifies the receipt before applying its exit-cost limit.

Estimated proceeds use Raydium's expected output and assume USDC is worth
USD 1. Pool fees are included in that output. Solana gas and priority fees are
excluded. The report separately exposes the minimum output at 50 bps slippage,
the quote fetch time, and the route pool addresses. A negative estimated cost
means the quote exceeds the CoinGecko mark for the requested position.
[Watch the 91-second StakeLens demo](https://share.descript.com/view/pWFagjoYAj8)

Exit cost equals the requested USD position minus estimated proceeds. Live-mode provider errors return HTTP 502 without falling back to fixture data.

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
reports a confirmed, successful transaction with the expected memo, buyer,
and USDC transfer to the seller. Paid mode uses SQLite for a durable payment ledger. Set
`STAKELENS_PAID_DB` to an absolute path on a persistent, private volume when
deploying. The default is `stakelens-paid.sqlite` in the working directory.

Set `STAKELENS_PAYMENT_RETRY_FILE` to a new file inside a private directory
before invoking `cli:paid`. The CLI saves the original authorization before
sending it. Run the identical command with the same file to retrieve the original
report, signed receipt, and payment response after a dropped response or server
restart. Use a different file for a new purchase. The retry file is a bearer
credential and should stay outside the checkout.

The server reserves each transaction message before settlement and saves the
completed response before sending it. If the server stops after settlement
starts and before it saves that response, retrying with the original
authorization returns HTTP 409 (pending reconciliation). The payment may
already have settled on-chain. While the reservation is pending, the server
makes no second settlement attempt for that authorization and returns no
completed report or receipt.

Keep the original retry file and contact the service operator to resolve the
payment. The operator must check the on-chain outcome before treating the
purchase as paid or unpaid. Creating a new retry file can authorize a separate
payment. StakeLens currently requires manual reconciliation for this case.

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

## Buyer agent: apply an exit-cost limit

With the paid CLI configured as above, ask it to assess a $10,000 JitoSOL
exit against a maximum estimated exit cost of 20 basis points:

```sh
npm run cli:paid -- J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn 10000 http://127.0.0.1:3000 --max-exit-bps 20
```

The buyer accepts only the configured single-payee 0.01 devnet USDC charge.
It verifies the signed report, assessment memo, and exact settled USDC
transfer before returning `within_limit` or `hold_for_review`. A quote at the
limit is within it. Set `STAKELENS_DEVNET_RPC` to use a custom devnet endpoint
for receipt verification. The output
includes the position, market price, estimated proceeds, limit, calculated
cost, sources, signed receipt, and settlement link. The agent never submits
a swap. In live mode, CoinGecko supplies the market price used to size the
position, and Raydium supplies the estimated proceeds for that size.

Run the same command with the same `STAKELENS_PAYMENT_RETRY_FILE` after a
server restart to recompute the decision from the original report and receipt
without a second charge.

![Buyer agent flags a verified quote above its 20 bps limit](docs/demo/agent-decision.jpg)

[Recorded decision and signed report bundle](docs/demo/decision-rehearsal.json).
> **Why the agent paused**  
> CoinGecko’s public [GeckoTerminal](https://www.geckoterminal.com/) feed priced JitoSOL at $76.1852. For a $10,000 position, Raydium quoted $9,968.12 in estimated proceeds. The $31.88 shortfall exceeded the buyer’s $20 limit (20 bps), so the buyer returned `hold_for_review` after verifying the signed report. No swap was submitted.

The recorded run used the public feed. The separate Analyst check exercised the authenticated CoinGecko paths above.

## Compare three exit sizes under one spending cap

With the paid buyer and live server configured, compare $1,000, $5,000, and
$10,000 JitoSOL exits:

```sh
npm run cli:compare -- J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn http://127.0.0.1:3000 --max-exit-bps 20 --max-total-usdc 0.03 --retry-dir /private/path/comparison-1
```

The command independently verifies three 0.01 devnet USDC purchases and
returns the largest tested size within the requested limit, or `null` if none
qualify. Each result includes its signed report and receipt. These are
alternative exit sizes. The command does not treat the quotes as additive
or submit any swap.

Reuse the same private retry directory to recover the original three reports
and receipts without paying again. Use a new directory for fresh quotes.
If a request fails, the command stops without making a recommendation.
The retry files are bearer credentials and should stay outside the checkout.

![An agent can buy the evidence it needs, verify it, and stay inside the operator’s limits.](docs/demo/verified-research.webp)
