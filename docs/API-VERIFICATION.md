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
