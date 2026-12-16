<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/rwabit-horizontal-dark.svg">
    <img src="public/brand/rwabit-horizontal-light.svg" alt="RWAbit" width="240">
  </picture>
</h1>

<p align="center"><strong>Compare Solana tokenized stocks across exchanges, issuers and the US equity market.</strong></p>

<p align="center">
  <img alt="Solana mainnet" src="https://img.shields.io/badge/Solana-mainnet-7040BD">
  <img alt="CoinGecko API" src="https://img.shields.io/badge/CoinGecko-API-467A18">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-171717">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-336791">
</p>

<p align="center">
  <a href="https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/"><strong>Open RWAbit</strong></a>
  · <strong>Demo video — link pending</strong>
  · <a href="https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data">Long Tail Hackathon · Trading &amp; Financial Markets</a>
</p>

A trader sees two prices for NVIDIA. Are they for the same Solana mint, two issuers with different terms, or a token and a US share? A ticker alone cannot answer that. **RWAbit** separates those comparisons and shows the venue, quote currency, last trade and liquidity evidence behind each gap.

[![Exchange Arbitrage showing the two venues, prices, volume, depth and observation times for each route](docs/images/rwabit-exchange-2026-12-15.png)](docs/images/rwabit-exchange-2026-12-15.png)

| [Cross-Issuer](https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/?mode=issuer) | [Asset details · NVIDIA](https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/assets/nvidia) |
| --- | --- |
| [![Cross-Issuer in dark mode comparing token products by venue](docs/images/rwabit-issuer-2026-12-15.png)](docs/images/rwabit-issuer-2026-12-15.png) | [![NVIDIA price history and four Solana issuer products with their public mints](docs/images/rwabit-asset-2026-12-15.png)](docs/images/rwabit-asset-2026-12-15.png) |

Live application captures from 15 December 2026. Powered by [CoinGecko API](https://www.coingecko.com/en/api/). On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com/).

**Coverage · December 15, 2026 at 09:29 UTC** · 678 tracked stocks with verified Solana mappings · 32 observed venues (24 CEX, 8 DEX) · 197 current Exchange comparisons in the overview. Cross-Issuer showed 17 comparisons across 15 equities. [Snapshot and counting method](docs/API-VERIFICATION.md#public-scanner-snapshot). Counts refresh independently. A tracked stock may have no fresh comparison.

## Try it in three steps

1. **Exchange Arbitrage** — Select a CEX or DEX family, filter by venue and USDC or USDT, then open a route. Compare the two last trades and inspect aligned price and spread charts over 1h, 24h or 7d.
2. **Cross-Issuer** — Open one stock to see each issuer’s price range, selected markets and history for the same quote. Check the [asset catalog](https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/assets) for the exact mints.
3. **[TradFi vs DeFi](https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/?mode=tradfi)** — Sort by highest premium or largest discount against Alpaca’s IEX reference. Select a token market to compare its chart with the stock’s trading session.

No wallet is needed to explore. Connect a Solana wallet to save stocks and routes in the browser-local **Watchlist** or inspect recognized holdings in **Portfolio**.

## How CoinGecko API is used

One [worker](src/worker/pipeline.ts) collects observations for everyone. Browsing, filtering and opening charts read stored data without spending CoinGecko credits.

| Stage | Endpoints and decisions |
| --- | --- |
| Discovery | `/rwas/list`, `/rwas/markets?asset_type=stock`, `/rwas/{id}?tokens=true` and the RWA issuer directory connect listings to products, coin IDs and Solana mints. |
| Spot prices | `/rwas/{id}/tickers` and selected `/coins/{id}/tickers` supply trade evidence. `/exchanges/{id}` checks venue type. [Shared requests](src/worker/cex-batch.ts) to `/exchanges/{id}/tickers?coin_ids=…` cover multiple due stocks. |
| Solana DEX | Under `/onchain/networks/solana`, the worker uses `/dexes`, `/tokens/multi/{mints}`, `/tokens/{mint}/pools` and `/pools/multi/{pools}` to discover and verify pools. [Token trades](src/worker/dex-market.ts) from `/tokens/{mint}/trades` can establish a last trade. Pool state alone cannot. |
| History and cost | Stored observations drive route charts. `/rwas/{id}/market_chart` supplies a cached aggregate fallback for asset charts. The [quota ledger](src/worker/budget.ts) reserves attempts before dispatch and reconciles against `/key`. |

The [scheduler](src/worker/schedule.ts) groups routes by stock, prioritizes HOT and WARM routes and adjusts polling to measured throughput and remaining credits. PostgreSQL caches metadata and pool evidence across restarts. A [December 9 probe](docs/API-VERIFICATION.md#version-021-batch-contract-review-9-december-2026) matched six MEXC markets in one exchange request versus four individual RWA requests.

## How Solana is used

RWAbit checks the issuer and exact mint against a publicly listed underlying, then validates [pool identity](src/worker/dex.ts) and the canonical quote mint. It keeps USDC and USDT separate. The [Wallet Standard connection](src/components/wallet.tsx) needs no signature. The [portfolio reader](src/lib/portfolio.ts) calls `getTokenAccountsByOwner` for SPL Token and Token-2022, sums balances by mint and shows the highest eligible fresh price with its venue. This is an indicative valuation.

```mermaid
flowchart LR
  UI[Next.js frontend] --> API[Next.js API routes]
  API --> DB[(Supabase PostgreSQL)]
  API -->|Wallet balances| RPC[Solana RPC]
  W[Concurrent Node.js worker] -->|RWA, tickers, pools and trades| CG[CoinGecko API]
  W -->|IEX and market sessions| A[Alpaca]
  W -->|Snapshots, history, leases and quotas| DB
```

## Reading the numbers

- **Exchange** compares the same token across distinct venue families. Gross spread is `100 × (high − low) / low`. Current routes require at least 0.25%, trades at most 15 minutes old and at most five minutes apart, plus an observation-age check. Stale observations and gaps remain distinguishable.
- **Issuer and stock comparisons** use reported prices. A mint mapping does not prove equal share units, redemption rights or consistent multiplier treatment. IEX is a single feed. Check session status and timestamps before interpreting a premium.
- **Execution risk** includes thin liquidity, slippage, fees and transfer restrictions. Last trades are not executable quotes. RWAbit never places orders or promises returns.

## Getting started

For an immediate walkthrough, use the [live app](https://rwabit--rwabit-web--mvd5z4kw8kyh.code.run/). Local development requires Git, Node.js 24.23.0 or later in the 24.x line, npm 11 and a dedicated Supabase PostgreSQL project. Commands use Bash and nvm.

```bash
git clone https://github.com/affatanr/rwa-platform.git
cd rwa-platform
nvm install
npm ci
test -e .env || cp .env.example .env
mkdir -p certs
```

Set `DATABASE_URL` to the **Session pooler** URI (port 5432) and `RWABIT_PROJECT_REF` to the matching project reference. Download the [Supabase CA](https://supabase.com/docs/guides/platform/ssl-enforcement) to `certs/supabase-prod-ca-2021.crt`. Keep secrets local. Run `npm run db:check` and stop if identity verification fails or unrelated objects appear.

- **New, empty project** — After confirming the target, run `npm run db:migrate` once, then `npm run db:check`. The versioned migrations create the schema. Market data appears after ingestion.
- **Populated RWAbit database** — Confirm coverage is ready and skip initialization. Stored observations remain readable when the worker is stopped.

```bash
INGEST_ENABLED=false TRADFI_ENABLED=false npm run dev -- --hostname 127.0.0.1
```

Open [localhost:3000](http://localhost:3000). This starts only the web app.

**Optional live worker** — Requires authorized API access and database writes. Use the [environment template](.env.example) to set the CoinGecko key and access expiry in `.env`. Calendar-month credits and rolling egress accounting update automatically. Verify the [budget and provider settings](docs/DEPLOYMENT.md#7-validate-the-release-before-continuous-operation). On a 500,000-credit plan, the ceiling is 450,000, including a 30,000 service allocation. The other 50,000 stay in reserve.

```bash
npm run worker:status
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker
```

Stop with Ctrl-C. Even with ingestion disabled, starting the worker runs database maintenance. For authorized TradFi use, supply Alpaca credentials only to the worker and set [all three approval flags](docs/MARKET-DATA.md#tradfi-v04) on both processes, removing the `TRADFI_ENABLED=false` overrides. RWAbit’s public display permission does not transfer to other deployments.

## Testing and deployment

```bash
export INGEST_ENABLED=false TRADFI_ENABLED=false
npm run lint && npm run typecheck && npm test
npx playwright install chromium
npm run build && npm run test:e2e
```

Integration tests use temporary PGlite databases. Playwright uses a fixture-only server. The optional historical replay needs a private export.

[Architecture](docs/ARCHITECTURE.md) · [Market data](docs/MARKET-DATA.md) · [Database](docs/SUPABASE.md) · [Egress and scheduling](docs/EGRESS.md) · [Worker verification](docs/API-VERIFICATION.md) · [Operator commands](docs/LOCAL-TOOLING.md#operator-commands) · [Docker Compose](docs/DOCKER.md) · [Deployment](docs/DEPLOYMENT.md)

## Built During the Hackathon

The first commit was December 3, within the December 1–15, 2026 build window. Run `git log --oneline --reverse` to follow the work.

| December | Milestone | Commits |
| --- | --- | --- |
| 3–5 | Project initialization, scanner, wallet reader and ingestion pipeline | `ed6a4ad` to `4dab2aa` |
| 9 | Batch-first polling, expanded DEX coverage and scanner controls | `5ccdc91` |
| 13 | Cross-Issuer comparisons and issuer price analytics | `2424fca` |
| 14 | TradFi references, concurrent worker improvements and Docker deployment | `6828564` and `770e08c` |

Thanks to CoinGecko and Superteam for the Long Tail Hackathon, Nasdaq Trader for listing directories, Alpaca for IEX references and TradingView for Lightweight Charts. No project license is included in this repository.
