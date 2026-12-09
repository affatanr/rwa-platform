# Asset coverage

Run `npm run audit:dex` to reproduce the v0.2 replay. Of 687 archived Solana registry ticker rows, 653 match an uppercase base using the row coin ID. Requiring the requested coin ID leaves 599 rows. Public listing and issuer-product eligibility leave 439 across 80 priority coin IDs. No archived pool response establishes an exact binding. After deduplicating families and enforcing spot CEX evidence, quote, trade age, skew and spread, the export permits 108 potential USDT CEX→CEX and 21 conditional USDC DEX→DEX comparisons. All other directions yielded zero. These observations span multiple collection times. The live backfill independently checks each mint.

## Historical MVP replay

The 3 December 2026 Demo export was analyzed locally. It spans several hours. All route and tier counts below describe retrospective observations. No market-data API calls or hosted writes were used for this audit.

| Inventory | Count |
| --- | ---: |
| RWA catalog entries | 1,911 |
| Underlying stocks / with any tokens | 1,583 / 1,429 |
| Stocks with Solana representations | 950 |
| Distinct Solana coin IDs / exact mints / issuers | 1,234 / 1,234 / 8 |
| Raw tickers / tokens with ticker rows | 1,684 / 398 |
| Explicit Pre-IPO IDs excluded in the Solana universe | 9 |
| Unresolved listing or instrument identity | 262 |
| Listed stocks lacking a recognized Solana stock product | 2 |
| Verified listed stocks with accepted Solana products / tokens | 677 / 885 |
| Eligible priced market observations / underlying stocks | 285 / 117 |
| Same-token, same-quote market pairs / unique stocks | 263 / 47 |
| Exchange routes meeting the default 0.25% display threshold | 108 |
| Verified cross-issuer pairs | 0 |
| Potential cross-issuer pairs awaiting unit evidence / stocks | 229 / 14 |
| Unique stocks with any verified comparison | 47 |

All 1,583 stock detail responses and ticker page sequences for 1,234 Solana coin IDs are present. Each ticker sequence ended with fewer than 100 records. The first Solana DEX registry page has a null next link. The export records 2,821 attempts, 2,820 saved responses and one HTTP 400 for the redundant second registry page. This establishes endpoint traversal for the supplied scope. It does not establish universal provider coverage.

## Evidence and limitations

The Nasdaq Trader directories dated 3 December identify active non-test common and ordinary equities. Matching requires symbol, normalized company identity, applicable share class, accepted issuer product, and a valid exact Solana mint. Unknown foreign listings, depositary receipts, unreviewed structures and ambiguous names remain outside coverage. The separate SPCX and ANT public-stock records matched exchange-listed Space Exploration Technologies and Anthropic common stock. Their Pre-IPO instruments remain excluded. Listing evidence expires after 14 days. Refresh the official files and review changes before rebuilding. [Nasdaq Trader definitions](https://www.nasdaqtrader.com/trader.aspx?id=symboldirdefs) · [SPCX listing](https://www.nasdaq.com/market-activity/stocks/spcx) · [ANT listing](https://www.nasdaq.com/market-activity/stocks/ant)

Historical CEX classification requires membership in the export's exchange list and a separately identified spot venue. The offline set is restricted to the venue IDs in the audit script. The production worker verifies the provider's centralized flag. DEX rows require membership in the Solana registry and exact base and quote mints. In 599 ticker records the DEX base differed from the known mint and matched its all-uppercase rendering. None was repaired by guessing. A provider coin ID and aligned base/quote are required. Fiat USD on Kraken has a separate fiat identity. SOL and wrapped native SOL can share a canonical quote on verified markets. [RWA ticker contract](https://docs.coingecko.com/reference/rwas-id-tickers) · [Kraken spot pairs](https://docs.kraken.com/api/docs/rest-api/get-tradable-asset-pairs/) · [Solana wrapped native token](https://solana.com/docs/tokens/basics/sync-native)

Each stock is evaluated at the last saved ticker-response time for that stock. The same production checks apply to trade age, observation age, five-minute leg skew, flags, quote units and outlier spreads. The tier replay compares each stock's most recent eligible historical snapshot. These observations were collected at different times. Cross-issuer equivalence requires dated instrument-specific terms and conversion factors. No such review was supplied. A token issuer's general marketing description is insufficient. [xStocks product documentation](https://xstocks.com/) · [Ondo Stocks](https://ondo.finance/ondo-stocks)

## Retrospective tiers and volume

| Tier | Assets | Warned routes | Affected assets | Target |
| --- | ---: | ---: | ---: | --- |
| HOT | 5 | 0 | 0 | 120 seconds |
| WARM | 15 | 0 | 0 | 300 seconds |
| COLD | 27 | 0 | 0 | Computed |
| ULTRA COLD | 70 | 0 | 0 | 6 hours |
| DORMANT | 560 | 0 | 0 | 14 days |

Of the 1,684 raw market tickers, 610 had a known volume below $2,000. None survived as a leg in a strict comparable route in this replay. The smallest leg volume among the 108 displayable comparisons was $10,803.09. Warnings test both market-specific 24h USD volumes, including when only one is known. Exactly $2,000 passes. The wider preliminary dataset included routes that did not pass the stricter checks. An operator can separately require a known minimum on both legs for HOT/WARM priority. Low-volume routes remain available in the scanner.

## Budget and reproduction

The hard ceiling is 450,000 on a 500,000-credit plan, counting account-wide usage conservatively. The initial service allocation is 30,000. The regular allocator retains another 3% planning margin. For each verified billing window, it deducts the projected service cost and HOT, WARM, ULTRA COLD and DORMANT demand. COLD divides its remaining measured request demand by the residual budget. The service estimate uses the greater of the unexpired planning allocation and the observed service rate with headroom. Additional ticker pages are conservatively represented in measured scan cost and service overhead. Under pressure the scheduler stretches effective intervals across tiers.

For the historical distribution, a full 31-day period, one request per refresh, zero prior use and default settings, the COLD interval is **476 seconds**. The model projects **407,367 regular requests and 437,367 total credits including planned service**. This is a scenario. The export is from the Demo token endpoint. It cannot measure future Analyst pagination, real service overhead, current account spending or actual reset time. The running worker uses its ledger and actual measured page counts. Its first verified live forecast is pending activation.

Run `npm run audit:coverage` with the private export in `.local/audit/`. The script writes its detailed replay there. No private export or audit payload is included in the app. The checked-in server reference contains only exchange-directory information. To refresh it, download the two official symbol files into that directory, run `python3 scripts/listing-directory.py`, review the source dates and run the tests. [Nasdaq-listed symbols](https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt) · [Other exchange-listed symbols](https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt)
