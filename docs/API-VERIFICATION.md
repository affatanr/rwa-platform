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
