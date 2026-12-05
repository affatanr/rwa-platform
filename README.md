# RWAbit

RWAbit compares observed spot prices for tokenized stocks with verified Solana mint mappings. The public scanner, PostgreSQL ingestion pipeline, wallet reader and test suite were built in December 2026. All prices are indicative. Timestamps, venue scope and missing values stay visible.

![Historical RWAbit scanner replay from the offline export](docs/images/scanner.png)

![Historical RWAbit stock catalog replay in dark mode](docs/images/catalog.png)

## Run locally

Use WSL with Node 24.23.0 and the npm version from that installation. The dedicated database has the foundation and coverage migrations. The first live run populated verified observations. The stabilization changes use the existing schema.

```bash
nvm use
npm ci
npm run db:check
npm run dev
```

Open http://localhost:3000. For a fresh checkout, use the variable names in `.env.example` and set the two required server-side values in an ignored `.env`. Preserve an existing `.env`. The coverage views serve verified snapshots after migration and the first approved scan. Legacy unverified data and offline exports stay outside these views. Stale observations are available from the scanner’s status filter, and remain available on asset and route detail pages.

| Command | Purpose |
| --- | --- |
| npm run dev:all | Start Next.js and the separate worker locally. With ingestion disabled, the worker performs scheduled bounded database maintenance only. |
| npm run worker:status | Show initial discovery, queue delays, tier intervals, actual throughput, storage and private accounting. |
| npm run db:check | Verify the TLS connection, expected database and project identity in a read-only transaction. |
| npm run db:generate | Generate a versioned Drizzle migration after a schema change. |
| npm run db:migrate | Repeat the identity check and apply reviewed pending migrations. |
| npm run db:maintenance | Preview storage pressure. Pass -- --apply to run bounded rollup and cleanup batches. |
| npm run build && npm start | Build and serve production locally. |
| npm run lint && npm run typecheck && npm test | Run static checks, domain tests and isolated PostgreSQL integration tests. |
| npm run build && npm run test:e2e | Exercise the UI in installed headless Chromium with mocked internal API and wallet data. |

Read the [live incident replay and worker stabilization report](docs/WORKER-STABILIZATION.md) for the observed loss of freshness, venue coverage, queue behavior and tier screenshots.

## Local API readiness

The 4 December read-only check found the foundation migration in the hosted journal. PostgreSQL returned SQLSTATE `42P01` for each of the three verified coverage views used by the scanner. The previous web build translated those errors to HTTP 503 on overview, quotes, venues, assets and opportunities.

The web process now checks database capabilities. With the complete foundation and the coverage migration pending, those five collection endpoints return HTTP 200 with `X-RWAbit-Coverage: pending`. Lists are empty, overview metrics are null, and the UI displays “Awaiting verified market coverage.” Portfolio skips public RPC reads in this state. Item details stay temporarily unavailable, and saved IDs are preserved. `/api/health` reports `awaiting_coverage`. A connection failure or incomplete schema still returns HTTP 503. The application rechecks capabilities within 15 seconds and automatically resumes verified reads after migration. New verified observations require an approved scan.

## How CoinGecko API is used

A single worker discovers underlying stocks, verifies their tokens, reads paginated spot tickers, and caches aggregate charts. It verifies exact mint, token, venue type, price direction and timestamps before ranking. Same-token comparisons show indicative gross spread, weaker-leg volume and directional 2% depth. Estimated net requires three explicit cost assumptions. Cross-issuer comparisons require equivalent economic rights and a sourced shares-per-token factor. The TradFi tab stays disabled pending feed and licensing verification.

PostgreSQL holds market snapshots, market-level history, route lifecycles, shared cache entries, reservations and scan state. Each upstream request reserves budget before HTTP. The scheduler reconciles account-wide usage, protects 50,000 of 500,000 credits and enforces a 450,000 total ceiling, caps the local rolling minute window, and adjusts cadence for observed pagination, coverage and storage pressure. Public filtering, sorting, paging, charts, watchlists and builds read internal data only. The development smoke uses a persisted cap shared across restarts. Continuous polling requires explicit opt-in through `INGEST_ENABLED`.

Raw observations default to 48 hours. The maintenance job aggregates complete market-hours before deleting covered samples. Hourly observations and closed routes last 30 days and scan diagnostics last seven days. At 250 MB the worker warns, at 350 MB it compacts and slows sampling, and at 400 MB it pauses new detailed history. Bounded local response caches and monthly payload estimates reduce database traffic. Verify actual disk, WAL and billing egress in the Supabase dashboard.

## How Solana is used

The Portfolio accepts a public address or a Wallet Standard connection. It reads SPL Token and Token-2022 accounts, sums raw balances by exact mint, and values recognized holdings using the highest fresh eligible price. Each holding identifies the venue and the price timestamp. Holdings with unknown prices are excluded from the valued total. No signing or transaction APIs are used.

## Database and deployment

Use the dedicated Supabase Session pooler locally. The checked-in public Supabase 2021 root CA enables hostname and certificate verification. Operators may set `DATABASE_CA_FILE` for a provider CA rotation. The migration guard compares the connection target with the project-scoped local MCP configuration or an explicitly supplied `RWABIT_PROJECT_REF` in environments without local tooling. Keep credentials on the server. Use a separate migration role and least-privileged runtime roles when deploying. Deploy the web process and long-running worker separately. Public web hosting, billing changes and activation require separate approval.

The tests use in-memory PostgreSQL through PGlite, including a real postgres.js connection to an ephemeral loopback port. They do not migrate, reset or seed the hosted project. Leave `TEST_DATABASE_URL` blank unless a separate test database is designated and verified. The browser suite uses Chromium's installed executable or `PLAYWRIGHT_CHROMIUM_EXECUTABLE`.

## Before enabling continuous ingestion

1. Use Node 24.23.0. Run the isolated tests and build below. PostgreSQL tests use PGlite; the screenshot test uses an optional private historical export.
2. In the CoinGecko dashboard confirm billing boundaries, actual account-wide consumption, credit and minute limits, expiry and disabled overages. Configure the verified UTC timestamps in `COINGECKO_PERIOD_START` / `COINGECKO_PERIOD_END` and the conservative current usage in `COINGECKO_PERIOD_OPENING_USED`. Keep `INGEST_ENABLED=false` and `TRADFI_ENABLED=false`. Explicit dates must be renewed each billing period. Set `COINGECKO_ACCESS_EXPIRES_AT` for time-limited access.
3. Run `npm run db:check` to verify the designated database. The hosted coverage migration is already applied. Review the dated equity directory before its 14-day expiry and review issuer/venue changes.
4. Run `npm run worker:status` and `npm run worker:activity`. The latter reports the last 25 tier changes. A new database has no recorded tier membership until successful observations. The worker calculates its first forecast after reconciling account usage. Keep any one-shot verification inside the remaining cumulative smoke allowance.
5. Only after **explicit approval to start continuous ingestion**, run `INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker` in a dedicated terminal and `npm run dev` in a second terminal. Inspect status and activity; use Ctrl-C in the worker terminal to stop. Check the saved ingestion flag in worker status before running a worker command. Opening any public page cannot start the worker.

```bash
nvm use
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
```

`COINGECKO_SERVICE_RESERVE` starts at 30,000 credits. `RWABIT_PRIORITY_MIN_VOLUME_USD=0` enables warning-only behavior. Set it to 2000 to restrict priority ranking to routes meeting that minimum on both markets. The scanner's individual minimum-volume filter and warning control remain independent. [Offline audit, tier counts and budget example](docs/ASSET-COVERAGE.md)

## Demo and submission

1. Open Overview and compare the two legs in Pair / Route. Select stale observations if collection is paused.
2. Exclude a venue, switch comparison modes, and open a saved route to inspect aligned price and spread history.
3. Show the asset's mint and issuer, then show the read-only portfolio flow. Use a public address only with its owner's consent in a recorded demo.

The local build and screenshots are available for review. The public repository, hosted URL, demo video of up to three minutes and submission remain operator steps. The sponsor lists a 1–15 December build window and complimentary Analyst access through 31 December 2026. Confirm the exact submission cutoff and account expiry with the sponsor before publishing. [Hackathon requirements](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)

[Observed API coverage and consumption](docs/API-VERIFICATION.md) · [Product requirements](docs/PRODUCT.md) · [Database operations](docs/SUPABASE.md)
