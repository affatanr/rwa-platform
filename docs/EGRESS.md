# Supabase egress and scan cadence

## Operating decision · 16 December 2026

The worker is paused. Leave it at zero instances until explicitly authorized. The supplied organization Usage snapshot was already **5.631 GB** for 2 December 2026 through 2 January 2027, above the 5 GB included allowance. No change to the app can recover those bytes. The warning gives a one-time grace period with Fair Use enforcement beginning 15 January 2027. Reconcile each cycle in the [Supabase dashboard](https://supabase.com/dashboard). Use decimal units. A 4 GB budget over 31 days allows **129.03 MB/day or 5.38 MB/hour** across the entire organization.

### Production evidence

[Supabase egress accounting](https://supabase.com/docs/guides/platform/manage-your-usage/egress) includes outgoing database traffic through the shared pooler. On 15 December, 3.802 GB was attributed entirely to that path. At that daily rate 30 days would consume 114.06 GB and 31 days 117.86 GB. Database size, HTTP response sizes, query execution time and Northflank network ingress are different measurements.

- PostgreSQL read-only diagnostics and the project-scoped Supabase MCP showed 12,059 scans and 444,334 SQL statements from 09:59:48 to 23:39:24 UTC on 15 December. At 23:35 the preceding hour had 865 successful scans. The final 61 overlapping minute buckets recorded 871 jobs, 1,084 attempts, 122 pool batch requests covering 437 items and 154 DEX trade requests. These windows overlap.
- Northflank MCP showed one web instance and zero worker instances. Near the stop, mean inbound network samples were about 418 kbps for the worker and 1.64 kbps for web. Worker ingress also includes upstream API responses. At 08:29 UTC on 16 December, PostgreSQL showed no leader, no outstanding asset claims, no scans over eight hours and the legacy web counter still at 77,135,133 bytes since 23:53:54 UTC. This supports the attribution to continuous worker reads. The old counter included only selected application responses.
- The following ranking combines returned sizes with observed rates. PostgreSQL statement statistics are cumulative, normalized across parameters and do not expose provider-billed bytes. Treat these as causes and order-of-magnitude estimates. Do not sum them as an invoice.

| Source | Before | Change |
| --- | --- | --- |
| Issuer directory | 96,050 B on each eligible mapping check. All 46 comparable stocks sampled were in the 1–7 day path. At 865 qualifying scans/h this alone could move 1.99 GB/day, plus up to 138 MB/day on minute upkeep. | Check every issuer, CoinGecko ID and mint with SQL. Transfer only the decision. Cache warmers inspect expiry without reading the body. |
| Ranking | 318,680 B of schedules for 46 comparable stocks per pass, up to 1.38 GB/day at 20 s. 7,266 calls and 328,292 returned rows at 23:35. | Count settled assignments and update deadlines in PostgreSQL. Transfer only changed assignment inputs. Plan every 45 s. |
| Claim, proof, batch and venue reads | 22,625 claims from 91,488 probes. HOT/WARM/COLD schedules averaged 3.6/7.2/7.0 KB. Proof queries returned 257,805 rows in 27,976 calls. | Share empty probes across four lanes. Deduplicate metadata by SHA-256. Load reusable tickers on demand, send only changed proofs and check conflicts and expiry on each read. |
| Scanners and history | One stock snapshot query returned 162,226 rows in 283 calls. Historical candidate scans returned 294,979 rows in 443 calls. | Bounded, per-process change sets, removal markers, normalized cache keys and shared in-flight requests. Validate history mappings in SQL and select only due, unoccupied work. |

The SQL side still evaluates verification and ordering. A changed price, membership, listing, rank or deadline invalidates the relevant snapshot. Hashing costs database CPU. Check latency and resource use on the two 0.2 CPU / 512 MB services. Each additional replica duplicates its cache. Health checks reuse the short schema probe. Session clients retain at most two connections each with 90 s idle timeouts to limit TLS reconnections. Private wallet responses remain isolated.

## Version 5 scheduling

Exchange Arbitrage, Cross-Issuer and TradFi token legs share one scan per stock at its highest ranked exchange tier. Five HOT and fifteen WARM route seats remain. The last persisted v4 plan had 2/5/38/85/548 stocks across the tiers. In the last hour, 136/475 HOT, 184/842 WARM and 532/3,384 COLD consecutive stored price comparisons were unchanged, grouped by final tier. Of 20/73/270 markets in those tiers observed during the hour, 14/52/235 had a last trade less than five minutes old at observation. Prices were still moving frequently, so the two fastest cohorts remain within the five-minute freshness window.

| Work | Old | Normal / warning | Reduced | Protective |
| --- | --- | --- | --- | --- |
| HOT | 60 s | 120 s | 120 s | 150 s |
| WARM | 120 s | 180 s | 210 s | 240 s |
| COLD minimum | 60 s, last effective 222 s | 360 s | 405 s | 420 s |
| ULTRA COLD | 6 h | 6 h | 9 h | 12 h |
| DORMANT / no eligible product | 14 d | 14 d | 14 d | 14 d |
| Ranking | 20 s | 45 s | 45 s | 45 s |
| DEX lane after work / idle | 10 / 30 s | 20 / 45 s | 20 / 45 s | 20 / 45 s |
| DEX discovery and IEX history minimum spacing | Existing job timers | Existing job timers | 60 s | 300 s |

These are targets or lower bounds. Service spending, population, page cost, storage pressure and measured busy-time throughput can lengthen the plan. COLD may reserve up to 40% of non-background capacity when needed. Existing deadlines can move earlier and are never postponed by a tier change. After downtime each due asset gets a future deadline without a replay of missed scans. Unfinished observations retain their retry logic. Pool updates continue between discovery passes. Initial discovery, backfill positions and the persistent quota ledger survive restart.

The old 30 s reference lane polled a 60 s job gate. IEX open-market refresh now targets roughly 150 s instead of a 120 s eligibility threshold. Closed-session references refresh after four hours instead of one, with five-minute checks for missing mappings and a wakeup at the session boundary. The five-minute open reference age, 15-minute trade age, five-minute trade skew and closed-session rules remain. The scheduler stores actual intervals separately from the cadence input used for evidence. Newly sampled HOT/WARM observations can remain current for at most five minutes and COLD for 440 s. Slower work can create honest gaps and miss brief price moves. Frontend polling remains 15–30 s on visible market pages. Exchange responses have a 12 s cache ceiling. Cross-Issuer and TradFi recheck timestamps on selection even with longer shared snapshot lifetimes.

### Measured offline results

Local PostgreSQL protocol bytes from the PGlite socket in `tests/live-worker.test.ts`, excluding TLS and fixture setup. Eight stocks, two issuers, three markets each. The scan fixture uses mocked upstream data without a hosted leader or live DEX traffic.

| Operation | Received | SQL statements |
| --- | ---: | ---: |
| Old issuer directory body alone | 96,009 B | 1 |
| Complete recurring scan, changed / warm metadata | 3,470 / 2,667 B | 19 each |
| Planning cycle | 2,472 B | 20 |
| Empty queue claim | 90 B | 1 instead of up to 4 simultaneous probes |
| Empty pool-only probe | 454 B | 3 |
| Exchange page / identical repeat with warm trends | 14,604 / 217 B | 1 each |
| Catalog page / identical repeat | 6,946 / 193 B | 1 each |

Additional serialized result comparisons exclude protocol overhead. A 572-stock fixture returned 1,132,803 B on first load, 2 B unchanged, 1,996 B for one change and 46 B for a removal. Twelve unchanged pool proofs fell from 6,677 B to 2 B on repeat. One staged 100-proof candidate fell from 44,139 to 392 B plus a separate read only if selected. The 667-instrument caught-up history roster fell from 73,818 to 2 B. Active history pages still cost traffic. Twenty overlapping trend requests used one query, a 95% reduction. In the identical-key fixture, 29 of 30 concurrent callers shared the first load (96.7%). The next request after expiry fetched again. These are local reuse rates. Production cache hit rates remain unmeasured. Ten health calls plus ten identical quote requests needed one coverage probe and one quote read.


## Current evidence and forecast · 16 December, 09:00 UTC

Read-only Supabase MCP checks found 86,726,323 database bytes, 13 of 60 connections in the sample, no active worker lease and zero outstanding claims. Northflank MCP reported one web replica and zero worker replicas. Both use `nf-compute-20` with 0.2 CPU and 512 MB each. Web averaged 0.35% CPU and 31.77% memory over the ten minutes ending around 08:50 UTC. Northflank service billing exposes build and deployment plans. Neither monthly account balances nor reset dates were available through the connected tools. The [Northflank price list](https://northflank.com/pricing) lists two services on Sandbox. The observed two services would use both slots on that plan. MCP did not establish the team's subscription or remaining bandwidth.

A separate worker session appeared in the database between 08:40 and 08:49 UTC. The v2 meter recorded **2,729,492 estimated bytes and 3,887 statements in about 485 seconds**, equivalent to 20.3 MB/h or 15.1 GB in 31 days if sustained, excluding web. The minute records contained 134 jobs, 217 attempts and 689 DEX batch items across the broader startup window. The sample includes recovery work. At 3.45 MB/h, the worker would need about 47 minutes of budget for the same 2.73 MB. A backlog after downtime can take longer to drain, especially while expired metadata and pool state refresh. Its exact split and steady-state cost are unknown. The read-only status command saw 80,058,882 bytes across legacy counters, far below the supplied organization usage. This explains why the application leaves billed headroom unknown. The earlier fixture projection of 3.48–3.69 GB per cycle did not bound this burst. Do not use it as release evidence.

### CoinGecko

The last recorded [account check](https://docs.coingecko.com/reference/api-usage) was 08:40:27 UTC. The database accounted for 49,613 of 500,000 credits including subsequent reservations, leaving an estimated 450,387 provider credits and 400,387 below the application ceiling. The recorded limit is 500 requests/minute, with a working ceiling of 90% or a lower configured limit. The saved protective schedule covers 2/4/41/83/548 stocks and projects 189,151 regular credits plus 19,581 service credits over the remaining period, for about 258,333 total usage including prior spend at planning time. The approximately 191,667 credits left under the ceiling are conditional on that workload and outside use. The short recovery burst cannot safely run continuously.

[CoinGecko replenishes credits on the first of each month](https://support.coingecko.com/articles/7409560328-when-does-my-request-volume-monthly-api-credit-reset). The account uses UTC months, with the observed window ending 1 January 2027. A blank pair of legacy date settings or an expired full UTC calendar month selects automatic month boundaries. Explicit custom windows fail closed after expiry. Existing ledgers remain authoritative. Old opening values are never carried into a later month. Only a reserved `/key` request can initialize a new automatic ledger. Market requests require successful reconciliation. Account usage can only raise the reservation floor. The rolling request window crosses the month boundary. Expiry, the 450,000 ceiling, 50,000 reserve, 30,000 service plan, planning margin and existing service gates still apply. Account charges can differ from local reservations. The worker saves the most recent reported balance separately from its estimate on subsequent probes.

## Automatic egress control

No Supabase egress environment variables, billing dates or monthly edits are needed. Supabase [Management API](https://api.supabase.com/api/v1-json) and the connected project MCP do not expose organization-level billed shared-pooler totals and cycle boundaries. [Metrics API](https://supabase.com/docs/guides/telemetry/metrics) covers project performance. The application uses its own conservative rolling budget without management tokens or dashboard scraping.

- Web and worker measure driver responses, including row and column metadata, transactions and empty results. Only counters and timing metadata are saved. The two processes merge UTC hourly buckets in `rwabit.control` under `egress:v3:` approximately every minute of use. The existing 65-day cleanup bounds retention. Shutdown flushes worker counters. Restarts restore pacing delays.
- Every reconciliation includes the last 31 days, including the whole oldest partial hour, so a calendar change cannot grant a second budget. Existing v1/v2 counters remain intact and count conservatively for 31 days after their last update. They only cover part of the incident. Provider-billed remaining bytes stay unknown. The initial 31-day measurement window is protective. Accounting failures defer new worker jobs until reconciliation recovers. Measured projections select warning at 3 GB, reduced at 4 GB and protective at 4.7 GB.
- The planning envelope is **4.50 MB/h combined**, with a worker maximum of 3.45 MB/h. As web demand rises above 1.05 MB/h the worker gives up capacity. New worker jobs wait if web exceeds 4.25 MB/h, combined UTC-day usage reaches 108 MB or rolling traffic reaches 3.348 GB. A shared 45-second worker burst allowance lets in-flight work drain. Heartbeats continue. The capacity calculation includes non-overlapping wait time once across concurrent lanes. No history, freshness or verification rules are relaxed.
- Web has a separate one-hour burst allowance at 4.25 MB/h. Sustained pressure can return HTTP 429 with `Retry-After` on new reads. Health and valid cache hits remain available. A metered estimate cannot cover other applications, all network overhead, or traffic lost between the last flush and an abrupt stop. Bursts, overlapping work and smoothing can overshoot targets. The actual organization dashboard prevails.

| Duration from 09:00 UTC | Model at 4.50 MB/h | With 15% uncertainty allowance |
| --- | ---: | ---: |
| 24 hours | 108 MB | 124.2 MB |
| Until 1 January, 375 h | 1.688 GB | 1.941 GB |
| Until 2 January, 399 h | 1.796 GB | 2.065 GB |
| Full 31 days | 3.348 GB | 3.850 GB |

These are incremental scenarios for an authorized start. The organization already exceeded the included quota and has zero included egress left for the current cycle. Even the optimized rate would add traffic during the grace period. No live run of this revision has been authorized. The safer choice is to wait for a confirmed reset before enabling ingestion.

## Northflank rollout gates

1. Keep worker replicas at zero and automatic deployment disabled. No migration or extra paid service is needed. Use one web instance. Retain the existing provider keys, access expiry and safeguards. Remove obsolete egress settings if convenient. They are ignored.
2. After deployment approval, release web first. Verify health and scanner reads, check CPU and memory and confirm the restricted counter permissions support the new key prefix. Allow at least a minute of traffic and inspect `INGEST_ENABLED=false npm run worker:status` locally, or use `node db.cjs status` in a configured diagnostic container. Check `egress`, `credits`, `plan` and deadlines. These commands are read-only.
3. Confirm organization headroom on [Supabase Usage](https://supabase.com/dashboard). After separate ingestion approval, start one worker. Check the lease, reconciliation timestamp, live trades, outstanding jobs and `plan.capacityEvidence.egressWaitMs`. Compare dashboard deltas after one hour, six hours, 24 hours and a full trading session plus weekend. If sustained billed usage exceeds 5.38 MB/h or response quality is unacceptable, return worker replicas to zero and inspect web and worker estimates separately. Never clear counters or replay a missed backlog to force recovery.
