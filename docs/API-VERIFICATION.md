# Provider and database verification

Verified on 3 December 2026 UTC. The worker is disabled for continuous ingestion. The following observations describe the one-shot development scan.

| Check | Observed result |
| --- | --- |
| CoinGecko Pro /key | The implementation quota probe reported 499,996 remaining of 500,000. The worker also verified an account rate limit of 500/min and applied its lower local limit. |
| Stock catalog | Paginated /rwas/markets with asset_type=stock returned 845 candidates. Only assets with validated Solana mappings enter the public catalog. |
| Token metadata | /rwas/{id}?tokens=true yielded 3 NVIDIA, 4 Circle Internet Group, 3 SpaceX and 4 Alphabet Class A token mappings. Metadata includes coin ID, exact Solana mint and issuer. |
| Stock tickers | All four scans reached a short final page. The snapshot contained observations across eight recognized centralized venues, 21 fresh samples and five qualifying same-token routes. The wider scan also contained stale or otherwise unranked prices. Twenty-two market rows included upward depth. |
| Freshness | The last stock snapshot was published at 06:56 UTC. Rankings expire when either leg passes the trade-age or observation-age cutoff. Historic records can be inspected using the Stale filter. |
| Charts | Three seven-day aggregate stock-token charts were cached. The NVIDIA scan persisted before its chart parser rejected the response. The parser now reads the documented tokenized_prices field. Its previous response was not reconstructed. |
| Coverage limits | A complete ticker page sequence only describes provider pagination. Venue verification, freshness and exact-mint checks further restrict eligibility. No live DEX comparison or verified cross-issuer conversion was established in this sample. |
| Supabase | The driver used verified TLS and a read-only identity query before migration. Initial size was 11.14 MB, with no unrelated objects detected. Drizzle created eight RLS-enabled tables in the private rwabit schema. A subsequent dry run reported normal pressure at 12.24 MB. |
| Browser | Playwright MCP navigated to about:blank and opened the locally served production scanner. Automated Chromium tests also use fixture-only network responses. |
| Solana | The initial build used official RPC documentation. In the revised verification the Solana MCP list_sections call succeeded. The wallet reader uses the official getTokenAccountsByOwner RPC, both token programs, Wallet Standard account events, and exact raw integer quantities. The integration tests use an isolated RPC response. |

## Request accounting

One implementation MCP quota request and 33 reserved worker requests produced **34 implementation API attempts**. The development ledger also accounts for three earlier account requests, giving **37 of the initial 40**. Documentation MCP calls queried documentation. The first worker run exposed a JSONB serialization issue and a later chart response exposed the field mismatch above. Both attempts remained counted.

The local conservative ledger finished at 37 used against 500,000. The last provider-reported balance and the later local estimate come from different times. The dashboard remains authoritative for external key usage, billing and overage settings.

The worker verifies the Solana DEX registry and exchange metadata before classifying venues. The browser never submits ticker searches or fee estimates to CoinGecko. Cross-issuer rankings require dated, unexpired evidence of comparable rights and units. The checked-in review list is empty. Alpaca access, exchange/feed entitlements and public redistribution permissions have not been verified.

[CoinGecko RWA API](https://docs.coingecko.com/reference/rwa-overview) · [Quota field definitions](https://docs.coingecko.com/reference/api-usage) · [Solana token accounts](https://solana.com/docs/rpc/http/gettokenaccountsbyowner) · [Supabase SSL verification](https://supabase.com/docs/guides/platform/ssl-enforcement)

The revised eligibility and tier audit used zero CoinGecko market-data requests. The prior smoke counts above describe older eligibility rules. See [the current offline coverage report](ASSET-COVERAGE.md).

## Version 0.2 verification, 7 December 2026

The development run used the documentation MCP, the saved export, test adapters and read-only hosted inspection. Paid provider attempts during v0.2 development totaled **zero**. The prior ledger recorded 500 RPM, 5,987 accounted credits, 5,945 attempts and 2,082 service attempts. The working rate for that verified limit is 450 RPM before a lower operator cap or recovery backoff.

| Source | Verified contract and runtime interpretation |
|---|---|
| Account usage | Account-wide usage and remaining credits cover all keys. Use the lower applicable rate and the account-wide ceiling. The published response lacks authoritative period start/end dates. For each new ledger, use operator-confirmed dates and opening usage. [Account usage](https://docs.coingecko.com/reference/api-usage) |
| RWA tickers | Last trade, native last price, converted USD price and volume, provider flags, optional directional depth. Use actual timestamps. The public reference does not establish an instrument-specific freshness SLA. [RWA tickers](https://docs.coingecko.com/reference/rwas-id-tickers) |
| Coin and exchange tickers | Both supply paginated ticker observations. The exchange request accepts multiple coin IDs, stable base/target ordering and optional depth. The documented Pro ticker refresh is about one minute. Identity, field completeness and age are checked on every response. [Coin tickers](https://docs.coingecko.com/reference/coins-id-tickers) · [Exchange tickers](https://docs.coingecko.com/reference/exchanges-id-tickers) |
| Token pools | Discovery supplies network-qualified token relationships, an exact pool address, DEX, pool-implied prices, reserves and volume. The worker checks supplied related token attributes for conflicting identities. It preserves a cursor for the 20-pool pages and withholds incomplete sets. [Pools by token](https://docs.coingecko.com/reference/top-pools-contract-address) |
| Multi-pool | Analyst and higher plans support up to 50 addresses per request. Missing addresses may be omitted. An unrecognized or expired local plan confirmation limits the batch to one. Pool data can update much faster than the worker's daily identity revalidation. Market publication still requires matching fresh ticker trades. [Multiple pools](https://docs.coingecko.com/reference/pools-addresses) |

A sequential fixture with five due stocks and two known exchanges used two successful pages in place of five asset pages. Two verified pools also shared one request in the PostgreSQL test. These measure conditional savings. Extra pagination, uncovered markets and provider errors still consume attempts. The first explicitly approved live run should compare endpoint counters, completed jobs, pool proofs, accepted markets and actual delay using the README procedure.

## Version 0.2.1 batch contract review, 9 December 2026

Official documentation was reviewed through CoinGecko Docs MCP and the published API reference. No paid provider request was made for this review.

| Endpoint | Documented behavior relevant to the planner |
|---|---|
| `/onchain/categories/{category_id}/pools` | Up to 20 ranked pools per page. Category results are a discovery hint and do not prove complete token coverage. [Reference](https://docs.coingecko.com/reference/pools-category) |
| `/onchain/networks/{network}/tokens/multi/{addresses}` | Multi-address token data with related top pools. The published changelog documents a 50-address maximum for paid plans. Returned token rows and included pools remain partial evidence and require exact local identity checks. [Reference](https://docs.coingecko.com/reference/tokens-data-contract-addresses) · [Changelog](https://docs.coingecko.com/changelog#february-2025) |
| `/onchain/networks/{network}/pools/multi/{addresses}` | Up to 50 addresses on Analyst and above. Missing addresses may be omitted. Returned price fields describe pool state and implied prices, not venue-specific last trades. [Reference](https://docs.coingecko.com/reference/pools-addresses) |
| `/rwas/issuers/list` and `/rwas/issuers/{id}` | The list is unpaginated. Issuer detail returns associated tokens and platform addresses, useful for a bulk metadata cross-check against locally approved issuer policy. [List](https://docs.coingecko.com/reference/rwas-issuers-list) · [Detail](https://docs.coingecko.com/reference/rwas-issuers-id) |
| `/rwas/markets` | Bulk RWA market metadata supports stock filtering and issuer selection. It is not a replacement for exact token mapping or ticker trade evidence. [Reference](https://docs.coingecko.com/reference/rwas-markets) |
| `/exchanges/{id}/tickers` | A request accepts multiple coin IDs and paginates 100 rows. Stable `base_target` ordering and depth are available. A batch must be checked for each expected market and page before coverage is complete. [Reference](https://docs.coingecko.com/reference/exchanges-id-tickers) |
| `/rwas/{id}/tickers`, `/coins/{id}/tickers` | Both provide paginated observations. Preserve actual last-trade time, quote identity, stale/anomaly flags, and distinguish incremental fallback coverage from a complete asset scan. [RWA](https://docs.coingecko.com/reference/rwas-id-tickers) · [Coin](https://docs.coingecko.com/reference/coins-id-tickers) |

Successful requests consume monthly credits. HTTP errors count toward rate limits. On-chain cache hits may be served without an additional credit, so forecasts conservatively reserve for successful calls unless runtime accounting establishes otherwise. [Usage credits](https://docs.coingecko.com/reference/authentication#usage-credits) · [Account usage](https://docs.coingecko.com/reference/api-usage)

The operator-approved live probe matched six fresh stablecoin markets on MEXC using one exchange request. The individual RWA baseline needed four requests across MCD, MSFT, META and NFLX. Separate requests returned 20 ranked category pools, 50 of 50 exact Solana token identities and 50 of 50 verified pool identities. The account ledger increased by nine attempts and nine credits, including one account-usage request. Queried coverage and table sizes were unchanged.

## DEX discovery optimization

The approved 9 December 2026 live sample completed at 16:49 UTC in 23.3 seconds. The candidate cohort used 50 eligible Solana mints, including 25 with verified pool and market evidence.

| Probe | Attempts | Result |
| --- | ---: | --- |
| Tokenized-stock category | 1 | 20 pools, zero eligible. Of the 20, 19 had eligible stock mints paired with unsupported quotes and one had no eligible mint. The earlier hosted cursor was already on page 30 with zero cumulative accepted pools. |
| Exact-mint token batch | 1 | 50 of 50 token identities, 33 included top pools, and 28 eligible stock/stablecoin pool proofs. |
| Solana quote-side Megafilter | 1 | 20 candidate pools, zero eligible exact stock/stablecoin proofs. |
| Individual pool pages for MRVLx, MAx and MUx | 3 | 17 eligible proofs across 23 rows. Individual pages can add depth where a top-pool batch leaves a useful gap. |
| Combined address verification | 1 | 50 of 50 pool addresses returned and 45 eligible pool proofs confirmed, including all 25 sampled prior proofs. |
| Token trades for MRVLx, MAx, MUx and ORCLx | 4 | 197 rows, zero fresh verified DEX markets and zero displayable routes. ORCLx returned a further cursor. The sample did not establish complete trade history. |
| Account reconciliation | 1 | Total ledger change of 12 attempts and 12 credits. Accounted use rose from 11,785 to 11,797. |

The probe preserved the 340 stored pool proofs, 398 completed mappings, 28 eligible DEX markets, earliest deadlines and table sizes. The lease was free after it ran. The new worker prioritizes mint and pool batches, defers individual work unsupported by stored evidence, and uses recent pool activity to select trade requests. Actual freshness and route coverage under continuous operation depend on real trading activity.

## Operator procedures

Run from the repository root in Bash. The replay requires a private export. The worker commands below consume quota and require explicit approval. Keep credentials out of shell commands and logs.

### First approved DEX backfill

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

### Bounded batch verification

The batch-first planner and compact Scanner controls passed offline verification. On 9 December an approved live probe matched six fresh MEXC markets in one request and confirmed 50-address token and pool batches. The probe used nine credits. See the batch contract review above. Use the existing database schema and local settings.

After explicit approval for paid verification, run the bounded sample with the continuous worker stopped.

```bash
npm run db:check
npm run worker:status
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker -- --verify-batches
npm run worker:status
```

The sample allows up to 14 requests including account reconciliation. It compares individual and exchange tickers for the same venue and checks category, token and pool endpoint support. It records verified batch capacity and uses normal accounting. Start the continuous worker only with separate approval.

For an explicitly approved DEX discovery comparison, run `INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker -- --verify-dex-optimization` while the worker lease is free. The command caps the sample at 12 CoinGecko attempts, including quota reconciliation. It compares category, exact-mint batch, quote-side pool filter and individual discovery, checks verified trades, and leaves market and discovery records untouched.

## Public scanner snapshot

Anonymous reads of the hosted application at 09:29 UTC returned the following counts. No wallet or direct provider requests were needed.

| Public read | Observation |
| --- | --- |
| `/api/overview` at 09:29:42 UTC | 678 tracked stock records with Solana products, 32 venues and 197 current Exchange comparisons. The latest scan time was 09:29:41 UTC. |
| `/api/venues` at 09:29:42 UTC | 24 CEX and 8 DEX venue IDs across observed markets. |
| `/api/opportunities` in Cross-Issuer mode at 09:29:46 UTC | 17 results. The scanner summary showed 15 distinct equities and three active issuers. |

The [read queries](../src/db/reads.ts) count eligible assets separately from current routes. The independently refreshed Exchange list returned 199 rows in total while the overview displayed 197. These reads do not form an atomic snapshot. Venue totals do not imply a fresh route for every venue or stock. The [December 14 verification](DEPLOYMENT.md) also recorded all three modes returning results together.

Token market data powered by [CoinGecko API](https://www.coingecko.com/en/api/). On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com/).
