# RWAbit

RWAbit compares observed spot prices for tokenized stocks with verified Solana mint mappings. The public scanner, PostgreSQL ingestion pipeline, wallet reader and test suite were built in December 2026. All prices are indicative. Timestamps, venue scope and missing values stay visible.

![Historical RWAbit scanner replay from the offline export](docs/images/scanner.png)

![Historical RWAbit stock catalog replay in dark mode](docs/images/catalog.png)

## Local troubleshooting

Keep exactly one active `DATABASE_URL` in the root `.env`. Node uses the last assignment, including an empty one. The read-only diagnostics can recognize a single Supabase Session pooler entry masked by a trailing blank duplicate. Delete only the empty duplicate before starting services. Write operations never use this recovery. Store diagnostics under ignored `.local/`, not the tracked `worker-status.txt`.

In fish, the npm scripts load `.env` directly. Do not source the file or put credentials on the command line.

```fish
mkdir -p .local
npm run db:check
npm run worker:status | tee .local/worker-status.txt
env INGEST_ENABLED=false TRADFI_ENABLED=true TRADFI_DISPLAY_APPROVED=false npm run tradfi:check
```

For a timeout, check each public host without keys. Any HTTP response establishes transport. A curl exit 28 with zero connect time indicates the connection did not finish. Compare Windows and WSL on the same network and try another permitted network if both fail. Do not turn off TLS verification.

```fish
for host in data.alpaca.markets paper-api.alpaca.markets
    curl -q -4 -sS --connect-timeout 5 --max-time 10 --retry 0 -o /dev/null -w 'HTTP=%{http_code} DNS=%{time_namelookup} TCP=%{time_connect} TLS=%{time_appconnect}\n' "https://$host/"
end
```

## TradFi vs DeFi · v0.4

[Open the scanner](http://localhost:3000/?mode=tradfi) for reported token USD versus IEX USD per listed share. The worker uses existing Solana markets and batches stock references independently. The project owner has confirmed Alpaca permission for public display in RWAbit. Both services still require all three TradFi flags for the approved use. See [feed selection and timing](docs/MARKET-DATA.md#tradfi-v04) and the [production deployment guide](docs/DEPLOYMENT.md).

On the scanner, select **Highest premium** or **Largest discount** to sort all matching markets before pagination. On a stock page, **Available Token Markets** defaults to lowest price. Select a row to update the dropdown, market card, metrics, link and chart. Gaps in the token series stay empty even when IEX bars are available.

For a private, already authorized local setup, run `env TRUST_PROXY=false INGEST_ENABLED=false npm run dev -- --hostname 127.0.0.1`. A separate approved worker reads the existing environment with `env TRUST_PROXY=false npm run worker`. Check `npm run worker:status` before and during the run, then after Ctrl-C. Check the lease, complete active minutes, queue delay by lane, Alpaca calls, history cursors, failures and credit ledger. Keep the feed disabled for uses outside the approved scope. Never copy local credentials to the web service.

Watchlist and Portfolio require a connected Solana Wallet Standard account. Saved items remain local to this browser across disconnects. The header account dialog provides copy and disconnect actions. No wallet signatures are requested.

## Cross-Issuer · v0.3

Open [Cross-Issuer](http://localhost:3000/?mode=issuer) for the largest observed percentage difference per listed equity and canonical quote. Filters apply before selection. Different issuers can trade on the same venue. Prices retain their reported token units. Share equivalence is unverified and a difference does not establish a tradable profit.

Select a comparison or use **Assets → stock → Related comparisons → Cross-Issuer** for every mapped product, market status and recorded history. Switch USDC and USDT separately. Use **7d** to inspect retained history when the worker has stopped.

`INGEST_ENABLED=false npm run inventory:cross-issuer` reads the designated database in a read-only transaction and writes the ignored file `.local/cross-issuer-research-inventory.json`. It separates observed markets, proof-only pools, registry metadata and possible ticker endpoints. Keep this research snapshot local.

## Run locally

Use WSL with Node 24.23.0 and the npm version from that installation. The dedicated database has the foundation and coverage migrations. The first live run populated verified observations. Version 0.4 uses those same tables and views. A stopped worker can serve retained observations while current routes expire.

```bash
nvm use
npm ci
npm run db:check
INGEST_ENABLED=false TRADFI_ENABLED=false npm run dev
```

Open http://localhost:3000. For a fresh checkout, use the variable names in `.env.example` and set the two required server-side values in an ignored `.env`. Preserve an existing `.env`. The coverage views serve verified snapshots after migration and the first approved scan. Legacy unverified data and offline exports stay outside these views. Stale observations are available from the scanner’s status filter, and remain available on asset and route detail pages.

| Command | Purpose |
| --- | --- |
| npm run dev:all | Start Next.js and the separate worker locally. With ingestion disabled, the worker performs scheduled bounded database maintenance only. |
| npm run tradfi:check | Private, bounded Alpaca IEX and Paper connectivity check. No worker, trading, CoinGecko requests or database writes. |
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

The worker reads RWA tickers, verifies native USDC or USDT market identities, and compares independent venues using timestamped last trades. It shares exchange requests between suitable due stocks and verifies Solana pool relationships separately. The five HOT and fifteen WARM seats belong to routes. Each stock needs only one refresh at its highest required priority. The catalog shows that effective asset tier. [Market-data contract](docs/MARKET-DATA.md)


## How Solana is used

The Portfolio reads the connected public account. It reads SPL Token and Token-2022 accounts, sums raw balances by exact mint, and values recognized holdings using the highest fresh eligible price. Each holding identifies the venue and the price timestamp. Holdings with unknown prices are excluded from the valued total. No signing or transaction APIs are used.

## Database and deployment

The [Docker Compose runbook](docs/DOCKER.md) covers separate web and worker images, isolated local checks, runtime credentials and rollback. The default profile starts only the web service.

Use the dedicated Supabase Session pooler locally. On a fresh checkout, download the project CA from [Supabase Database Settings → SSL Configuration](https://supabase.com/docs/guides/platform/ssl-enforcement). Save it as `certs/supabase-prod-ca-2021.crt` or set `DATABASE_CA_FILE` to its path. Git ignores the local certificate directory. TLS verification stays enabled. The migration guard compares the connection target with the project-scoped local MCP configuration or an explicitly supplied `RWABIT_PROJECT_REF` in environments without local tooling. Keep credentials on the server. Use a separate migration role and least-privileged runtime roles when deploying. Deploy the web process and long-running worker separately. Public web hosting, billing changes and activation require separate approval.

The tests use in-memory PostgreSQL through PGlite, including a real postgres.js connection to an ephemeral loopback port. They do not migrate, reset or seed the hosted project. Leave `TEST_DATABASE_URL` blank unless a separate test database is designated and verified. The browser suite uses Chromium's installed executable or `PLAYWRIGHT_CHROMIUM_EXECUTABLE`.

## First approved DEX backfill

Use the existing database and billing period. The operating checks below read the database. The offline audit requires the private export under `.local/audit/`.

```bash
nvm use
npm run db:check
npm run worker:status
npm run worker:activity
npm run audit:dex
```

Check the worker lease, account-wide headroom, provider expiry, directory freshness and number of pending mint mappings. The dashboard supplies the UTC billing boundaries. A newly created period ledger also requires a confirmed usage baseline. Restarts within that period reuse the ledger. `RWABIT_RPM_CAP` optionally lowers the working rate.

After approval for provider spending, run one bounded step while the worker is stopped. It acquires the leader lock, reconciles usage if due, checks the plan, and processes at most one token-pool page or one due pool batch. It saves its cursor and exits. It can use up to two provider attempts, including quota reconciliation.

```bash
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker -- --dex-step
npm run worker:status
npm run worker:activity
```

After approval for continuous ingestion, start the regular worker in its own terminal. It resumes pending backfill and scheduled assets. Fresh, eligible ticker observations are required before a verified pool can contribute a public discrepancy. Check status as jobs complete. Use Ctrl-C to stop the worker.

```bash
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker
```

For local verification, run the following commands with ingestion disabled for the shell. The database integration suite creates a temporary loopback PostgreSQL fixture. Browser tests start their own fixture-only production server.

```bash
(
  export INGEST_ENABLED=false TRADFI_ENABLED=false
  npm run lint && npm run typecheck && npm test && npm run build && npm run test:e2e
)
```

## Demo and submission

1. Open Overview and compare the two legs in Pair / Route. Select stale observations if collection is paused.
2. Exclude a venue, switch comparison modes, and open a saved route to inspect aligned price and spread history.
3. Show the asset's mint and issuer, then show the read-only portfolio flow. Obtain the wallet owner's consent before recording.

The local build and screenshots are available for review. The public repository, hosted URL, demo video of up to three minutes and submission remain operator steps. The sponsor lists a 1–15 December build window and complimentary Analyst access through 31 December 2026. Confirm the exact submission cutoff and account expiry with the sponsor before publishing. [Hackathon requirements](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)

[Observed API coverage and consumption](docs/API-VERIFICATION.md) · [Product requirements](docs/PRODUCT.md) · [Database operations](docs/SUPABASE.md)

## v0.2.1 operations

The batch-first planner and compact Scanner controls passed offline verification. On 9 December an approved live probe matched six fresh MEXC markets in one request and confirmed 50-address token and pool batches. The probe used nine credits. See the recorded baseline, model assumptions and screenshots in the [v0.2.1 report](docs/V0.2.1-PROGRESS.md). Use the existing database schema and local settings.

After explicit approval for paid verification, run the bounded sample with the continuous worker stopped.

```bash
npm run db:check
npm run worker:status
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker -- --verify-batches
npm run worker:status
```

The sample allows up to 14 requests including account reconciliation. It compares individual and exchange tickers for the same venue and checks category, token and pool endpoint support. It records verified batch capacity and uses normal accounting. Start the continuous worker only with separate approval.

For an explicitly approved DEX discovery comparison, run `INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker -- --verify-dex-optimization` while the worker lease is free. The command caps the sample at 12 CoinGecko attempts, including quota reconciliation. It compares category, exact-mint batch, quote-side pool filter and individual discovery, checks verified trades, and leaves market and discovery records untouched.
