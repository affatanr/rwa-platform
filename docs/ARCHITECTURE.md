# RWAbit architecture, delivery and testing

## Stack and deployment
Use current stable mutually compatible versions, verify official docs and record decisions in README; Node 24 LTS (latest patched 24.x), npm lockfile, strict TypeScript, Next.js App Router + React, Tailwind CSS, shadcn/ui, Lucide, TanStack Table and Query, Lightweight Charts (verify license/attribution), Zod, decimal.js, Vitest and Playwright. Hosted Supabase PostgreSQL Free, Drizzle ORM + versioned SQL migrations using postgres.js; PostgreSQL NUMERIC mapped to decimal strings. PostgreSQL is the only shared storage and cache for the MVP. It holds market snapshots, worker leases and quota reservations. Each web process may briefly cache bounded public reads in memory. See `docs/SUPABASE.md`. Solana Wallet Standard + compatible React integration and maintained Solana RPC SDK; support SPL Token/Token-2022. Use existing Node and Git; no Anchor or program deployment. Use a monorepo-like single npm project, not separate repos. Next.js deployed on Vercel (verify plan and resource limits); long-lived Node ingestion worker deploy separately to host with persistent process support or schedule a bounded job with a verified scheduler. Do not rely on Vercel Hobby cron to run every 2 minutes or on in-memory state inside serverless functions. No paid service setup without approval. Use the user-created hosted Supabase project immediately for local development; no local Postgres, Docker or Supabase CLI required. Tests use mocks or explicitly designated isolated test DB, never destructive tests on the shared project. Document production alternatives and actual constraints; no fabricated deployed URL.

## Proposed layout (adapt to existing repository)
```
src/app/                      # routes, layout, server route handlers
src/components/               # design system, tables, charts, market legs, wallet
src/features/{scanner,assets,watchlist,portfolio}/
src/lib/{domain,providers,db,cache,budget,validation,solana}/
worker/                       # scheduled ingestion, maintenance, CLI
migrations/                   # schema/versioned migrations
public/brand/                 # approved SVG assets
 tests/{unit,integration,e2e}/ # no live upstream in regular tests
```
No client import of provider secrets/worker code. Server-only provider boundary. Internal API returns decimal strings and nullable fields. Never put `.env` contents into frontend bundles. Use env validation; separate web/worker credentials where possible. Validate user filters, page limits, addresses and routes; parameterized SQL; rate-limit public endpoints and bound query cost. No public upstream proxy or arbitrary URLs. Serve only explicitly licensed data, don't cache indefinitely if terms prohibit it. Avoid external logo hotlinks if terms prohibit; provide graceful initials fallback.

## Database model (minimum)
- assets(id, symbol, name, asset_type, image, metadata_updated_at, aggregate_scope)
- issuers(id, name, source)
- tokens(id, rwa_id, issuer_id, mint UNIQUE, decimals, unit_factor nullable, evidence_url, effective_at)
- venues(id, name, market_type, network nullable, logo, verified_domain)
- markets(id, token_id, venue_id, quote_identity, pool_discriminator nullable, pair_label, safe_trade_url, transfer_status, unique canonical instrument key)
- market_latest(market_id PK, price_usd, volume_usd, depth_up/down, pool_liquidity nullable, source_traded_at, source_timestamp, source_fetch_at, observed_at, stale/anomaly flags, quality, scan_id)
- market_samples(market_id, source_timestamp, observed_at, price_usd, optional liquidity/volume, quality), indexed by market/time, unique normalized source observation identity
- opportunity_state(id, mode, rwa_id, lower_market_id, higher_market_id, first_seen, last_seen, last_qualified, status, peak, latest_spread, scan_id); use separate nullable stock reference leg for TradFi or generalized instrument FK
- scan_jobs/scan_runs(asset_id, tier, due_at, lease_owner, coverage, outcome, page counts, timestamps, errors)
- quota_ledger(period, provider, attempted/success/inflight, last reconciliation and actual remaining, configuration); atomic budget reservations and distributed lease
- market_hourly(market_id, hour_utc, open/high/low/close, count, first/last source timestamp, coverage/quality); unique market/hour. Derive hourly indicative pair history from temporally aligned representative observations; never treat independent OHLC extrema as a simultaneous spread. See SUPABASE.md.
- reference_quotes (phase 2, instrument identity + source/session/timestamp/basis/price); apply same bounded storage policy. Watchlist/filter/theme browser only; no users table.
Use primary keys, indexes (rwa, mint, venue, due_at, sample time), foreign keys, bounded retention, pagination, transactional writes. Publish coherent immutable snapshot version or transaction per asset scan, not partial mixed updates masquerading as same scan. A failed/partial scan never marks unvisited markets as zero or delisted. Reconcile confirmed delistings separately.

## Internal API contract (proposed)
- GET `/api/overview` snapshot summary, coverage, freshness, tier status (public sanitized, no quota secret/account details).
- GET `/api/opportunities?mode=&q=&venues=&minSpread=&minVolume=&minDepth=&status=&sort=&page=&pageSize=` paginated internal data, stable IDs, snapshot version, total/coverage. Add issuer/freshness/duration/watch filters as needed. Resolve watch-only locally or bounded ID list. Server computes from normalized stored records; may materialize/cache results. No upstream fetch on requests.
- GET `/api/opportunities/[id]` exact route, status/history metadata and latest legs; GET `/api/opportunities/[id]/history?range=1h|24h|7d` aligned samples/summary with gaps.
- GET `/api/assets` and `/api/assets/[id]`, `/api/assets/[id]/history`; cached prices/metadata. If missing aggregate history, enqueue deduped bounded worker job (no direct request); return pending state. No unbounded anonymous requests.
- GET `/api/venues` dynamic hierarchy and counts; `/api/portfolio?address=` or server-side RPC helper with validated public address, per-address short TTL/rate limits; no CoinGecko call for portfolio. Query SPL Token and Token-2022 accounts via verified Solana RPC methods, parse raw integer balances with correct decimals, sum by exact mint. No signing. Separate RPC provider limits.
- Internal worker health/usage command (`npm run worker:status` or authenticated endpoint); never expose API key or detailed account quota to public. Public `/api/health` sanitized health only.

## Environment and operation
The active `.env.example` lists settings. Preserve the local `.env`. Runtime app reads only required variables; validate by process. `COINGECKO_PRO_API_KEY` only worker/server; `DATABASE_URL`, optional `DATABASE_MIGRATION_URL` and `WORKER_DATABASE_URL`, Solana RPC URL, optional Alpaca credentials. Integration tests may use `TEST_DATABASE_URL` after verifying isolation as described in `docs/SUPABASE.md`. Default `INGEST_ENABLED=false` (canonical flag), `TRADFI_ENABLED=false`, no paid overage, runtime cost limits. README instructions: install, migrate, start web, opt-in bounded smoke test, opt-in worker, test, build, production worker deployment. Never use private wallet keys. No hidden automatic API traffic on package install or tests.

## Delivery sequence (do not stop at planning)
0. Inventory repo/skills/MCP, preserve existing work. Read specs. Verify docs, capture minimal live API evidence within 40 attempts if key present; otherwise proceed with tests and honest missing-data state. Create `docs/API-VERIFICATION.md` and short `docs/IMPLEMENTATION-PLAN.md`. Record blockers and version choices. Start implementation in same task unless user explicitly requests review-only or an irreversible operation is required.
1. Scaffold Next.js, design tokens, layout, approved logo, scanner tabs, grouped filters, table, details, assets/watchlist/portfolio shells; fixture tests only, explicit demo mode off by default. Set up lint/typecheck/test/build scripts.
2. Domain types + database migrations, CoinGecko client, mappings, normalizer, quota guard, worker, snapshot persistence and scheduler. Unit/integration tests before enabling live ingestion. Implement real public API and wire all screens. Validate a small live scan within separate explicit bounded budget (default max 40 attempts including phase 0; use existing evidence/cache, do not silently reset). Worker disabled until user opts in.
3. Complete pair charts/history, status transitions, pagination/filter persistence, external links, watchlist, Portfolio wallet/RPC. Run Playwright against desktop/mobile light/dark; capture screenshots and fix issues. Ensure no data is invented.
4. The shared worker batches IEX snapshots. The existing control table holds reference state and matched five-minute and hourly series. Public reads use the same verified markets as Cross-Issuer and require [approved TradFi access](MARKET-DATA.md#tradfi-v04).
5. Final reliability pass, docs, license/attribution, deployment instructions, actual test/build results, demo script <=3m, submission checklist. Verify current hackathon requirements/deadline and API access expiration from listing/account. Public repo and deployed demo prepared; do not publish/deploy or create paid infrastructure without permission. Avoid pushing secrets. Provide clear next commands for user.

## Test matrix / definition of done
Unit: exact token vs issuer vs unrelated symbol; cross-chain DEX rejected; CEX unknown transfer; duplicate markets; zero/NaN/missing, timestamp skew, stale/anomaly, reversed orientation; decimal precision; unit conversion unknown, signed TradFi discount; missing depth/volume; fee estimator blank and invalid inputs; route stable IDs, duration gaps and close/reopen; malicious trade links; quota forecast, multi-page cost, reserve, 429/backoff, expiry, concurrent lease and ledger restart.
Integration (mock upstream and temporary DB): first/full/empty page, partial scan, schema changes and nullable fields, old cache fallback, idempotent sample ingestion, no fabricated opportunities, migrations and retention, no cross-user leakage, query pagination/sorting/filter counts. Instrument fetch and assert public read/filter/pagination/detail/watch/portfolio requests consume zero CoinGecko calls. Assert tests/build never hit real API. Worker calls only via guarded provider client. RPC mock covers SPL + Token-2022, exact mint, decimals and wallet account switching.
E2E: initial scanner, 3 tabs, nested CEX/DEX select all/indeterminate and child exclusion, search/sort/page/columns, row and link behavior, deep link/share, price/spread charts with gaps, dark/light persistence, watchlist restore, Portfolio disconnected/read-only mock wallet, unknown/highest price display; disabled TradFi; loading/error/stale/empty; responsive 1440/1024/390, keyboard navigation; no overflow beyond table scroll; check browser console. Test safe external links without navigating real order flows. Verify no secret in bundle or git diff.
Commands: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run build`; define scripts or document alternatives. Report pass/fail/skipped precisely, actual API calls consumed and remaining if measured, unsupported coverage and deployment steps. Do not call fixture results live validation.

## Supabase operational requirements (v2)
`docs/SUPABASE.md` is normative for connection modes, retention and storage/egress protection. Define `npm run dev`, `npm run worker`, `npm run dev:all`, `npm run db:check`, `npm run db:generate`, `npm run db:migrate`, `npm run db:maintenance` (dry-run by default) and `npm run worker:status`. Install dependencies with npm using stable compatible versions and commit package lock. `dev:all` runs web and worker but ingestion stays disabled by default. No global installs without need. Use explicit migration commands, never automatic schema push/reset on startup. Add tests for RLS/grants, isolated test database, retention idempotency, failed rollup, size thresholds, read-cache invalidation, egress estimate and bounded query size. No live credits in automated tests. Keep all custom/third-party Skills and .codex local, under the rules in `.gitignore`.

## Local tooling v3
See docs/LOCAL-TOOLING.md. Use the optional Supabase PostgreSQL skill and read-only scoped MCP for inspection; write schema through Drizzle migrations only. Keep all agent configuration and skills local. The runtime does not depend on MCP or supabase-js. Verify actual configuration without exposing values, and report missing optional tooling without blocking implementation.

## Verified coverage and worker schedule

Migration 0001 adds private tier transitions, billing-period accounting and security-invoker views that hide legacy or unverified records. The ingestion transaction persists the market observations and most recent successful ranking inputs. The worker rebalances during operation and stores effective intervals and due times. Operator status and activity are local CLI commands. See [coverage and calculations](ASSET-COVERAGE.md) for eligibility and quotas.

## v0.2 worker and public reads

One worker owns the session advisory lock. It restores interrupted claims, reconciles the ledger and considers due work in the discovery, priority and background lanes. The queue considers deadline proximity and elapsed time since each lane was served. A separately paced backfill turn uses remaining service capacity. All provider calls share the same limiter and persistent reservations.

Existing PostgreSQL JSONB records hold the versioned tier plan, route seats, source counters, short-lived exchange packets, verified pools, backfill cursors and directory versions. The worker stages multi-page pool discovery before installing complete evidence. Public reads independently check current evidence, quote identity and both timestamps. Changing a route filter never changes the global ranks. The scanner polls every 15 seconds while visible, the catalog every 30 seconds, and venue and quote metadata every five minutes. A shared countdown clock runs locally. Normal server read caching is 12 seconds and the egress guard can extend it to two minutes.

Nasdaq Trader supplies the listing evidence. The worker attempts an update after seven days, validates both files and atomically installs a matching version with refreshed stock evidence. Failed updates retry hourly. Valid individual evidence remains usable through its 14-day lifetime. The checked-in directory bootstraps a new database. Version 0.2 requires no schema migration. [Operating procedure](API-VERIFICATION.md#first-approved-dex-backfill)

## v0.2.1 batch-first worker

The worker plans exchange requests by exchange and compatible coin sets, allowing assets with different venue sets to share exchange requests. A successful page is persisted with its observation time and per-asset coverage checks. Partial responses leave the missing markets eligible for retry. DEX category and multi-address endpoints seed persistent discovery, while per-mint pagination remains the completeness path. Known pool state refresh is independently scheduled from identity re-verification. CoinGecko reservations remain serialized under a transaction lock. HTTP requests for independent jobs can overlap. Every write path shares the existing leader lease.

## v0.4 concurrent refresh

One process retains the two-connection PostgreSQL limit, including the pinned leader session. Four market slots atomically claim distinct due stocks. HOT and WARM take priority while discovery, comparable COLD and background queues accrue service debt. With three outstanding claims, the queue protects the fourth slot for priority work due within 15 seconds, subject to the existing service debt rule. Startup selects at most 50 due, previously active or multi-venue stocks for up to five minutes. Restart restores interrupted claims and never backdates a fresh trade. Incomplete scans preserve existing coverage. Old or skewed trades on otherwise comparable pairs can keep COLD polling but cannot earn a public spread.

Planning, catalog upkeep, DEX work, current stock references, historical pages and heartbeat run independently. Identical in-flight requests share one reservation. Overlapping exchange groups reuse the same packet. The capacity planner observes busy wall time once across all slots, requires three complete active minutes and 20 successes in the current run, and keeps a 10% margin. Both status and planning use the UTC minute recorded in the counter key because queued writes can finish in a later minute. Compare throughput.completeActiveMinutes with scheduledRecurringScansPerMinute. The rolling 15-minute metric includes downtime. SIGINT or SIGTERM cancels idle waits and drains active work before releasing the lease. The CLI smoke and single-step modes keep separate bounds.

The approved v0.2.1 probe confirmed equal market coverage for the MEXC exchange batch and 50-address Solana token and pool batches. The capability is scoped to the verified key and billing period. [v0.2.1 verification and operating procedure](API-VERIFICATION.md#version-021-batch-contract-review-9-december-2026)
