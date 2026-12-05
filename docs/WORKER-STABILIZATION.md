# First live worker run, 4 December 2026 UTC

## Why displayed discrepancies disappeared

The dedicated database contained 261 successful market scans between 11:48:17 and 12:36:28. Each inspected a different stock. None of the 138 eligible routes had a close timestamp. Seven earlier anonymous failures ended by 11:47:29. Their records contain insufficient evidence to identify the failed asset or operation.

The table replays the public freshness predicate that was in effect during the run over the retained observations. Times are exact. The operator's screenshots identify minutes, so counts can differ within the first two reported minutes.

| UTC | Observed routes | Current | Older trade expired | Observation-age limit exceeded |
| --- | ---: | ---: | ---: | ---: |
| 11:52:59 | 88 | 88 | 0 | 0 |
| 12:03:59 | 136 | 59 | 77 | 0 |
| 12:08:59 | 137 | 4 | 133 | 0 |
| 12:22:59 | 138 | 1 | 137 | 0 |
| 12:29:00 | 138 | 0 | 138 | 0 |

McDonald's had 22 comparable pairs and 19 displayed routes at 11:52:52, with a maximum gross spread of 3.553%. The older trade on these routes expired between 12:02:27 and 12:05:44. Its repeat scan fell due at 11:57:53. The worker moved it from HOT to COLD at 12:05:11 without another observation. The retained data establish expiry and missed updates. Prices after the last observation are unknown.

The previous queue ordered every asset by an adjusted due time. Its largest priority offset was eight minutes, while untouched discovery entries could be hours older. Rebalancing then expired scores and recomputed deadlines without new evidence. First observations also inherited the fourteen-day interval of the unassigned tier. The public 15-minute trade rule still expired those routes. SQL replay accounts for the zero count without any UI filter or recorded convergence.

## Markets and identity

The database retained 460 accepted CEX market rows across 161 stocks and 24 venue IDs. There were zero accepted DEX markets. The Solana registry cache held 40 DEX IDs. Exchange metadata held 26 positive classifications and 17 negative classifications. The 138 route directions were all CEX → CEX. The application enumerates all directions from verified legs by price. Offline fixtures exercise CEX → CEX, CEX → DEX, DEX → CEX and DEX → DEX.

The earlier export contained 599 DEX records whose base matched only after uppercasing the Solana mint. The normalizer rejects these. It also requires the exact quote mint corresponding to the provider's canonical quote ID. The live worker retained accepted market observations, with no per-record rejection ledger. Its tables establish the absence at ingestion, before public filters or comparison. They cannot establish how many live ticker rows failed each check. New bounded counts record structurally parsed DEX rows, identity, instrument, base, quote and price/time rejections, and normalized rows before market deduplication.

Ondo Global Markets issues and redeems tokenized securities. Provider classification as centralized supplies insufficient evidence of an independent secondary spot venue. The application excludes its facility ID at normalization and when reading existing rows. This affects 143 historical markets, leaving 317 independent CEX market observations across 117 stocks and 23 venues. No retained exchange route included the facility. Eligible Ondo tokens at independent venues still qualify. [Ondo Stocks](https://ondo.finance/ondo-stocks) · [Ondo Global Markets protocol review](https://docs.ondo.finance/pdf/2025-07-14-cyfrin-ondo-global-markets-v2.0.pdf)

## Resume behavior

- The worker checks up to ten unknown venues per inspection. Positive and negative decisions are shared across assets for 24 hours. A rejected or unknown venue cannot form a leg. Usable legs commit during partial inspections. Short-lived PostgreSQL staging preserves the original observation time and compatible token identities across restarts. It holds up to eight snapshots of at most 256 KiB for five minutes. Expiry, changed identity or the storage guard can require a fresh ticker request.
- A partial or failed inspection preserves the latest complete ranking inputs. The worker records a retry and leaves prior routes open. Closing a route requires fresh, comparable observations of its two markets below 0.25% or in the opposite direction. Stale data remain available from the stale filter. Both source trade times and both observation ages govern public freshness.
- A persistent eight-turn queue reserves six priority starts, one first inspection and one background start when all lanes are due. Empty lanes lend capacity. Within a lane, the oldest deadline goes first. Each claim performs one current inspection. A missed deadline does not generate historical requests.
- An expired incumbent can keep its scheduler slot pending a new complete inspection. Stale prices supply no public rank or current discrepancy. A confirmed pair below the display threshold remains in recurring coverage. The planner can lengthen effective intervals under measured worker saturation, as well as under existing quota and storage limits. Capacity adjustment requires at least 20 successful jobs and eight busy minutes in the last ten complete minutes.
- The worker no longer sleeps after every successful job. It reads cached venue decisions in a batch and defers aggregate chart work on first inspections without comparable markets. The rolling request limit, ledger reservations, shared lease and account limits still apply to every provider request.

## Operator snapshot

At 12:49 UTC, 306 of 979 candidates had completed an initial inspection (31.26%). There were 673 pending, including two unresolved verified inspections. There were 263 verified Solana stocks, 45 inspected candidates without an eligible product and 219 verified stocks whose most recent complete scan found no comparable markets. These categories overlap. HOT/WARM/COLD/ULTRA COLD/DORMANT membership was 0/0/42/98/121. All 42 COLD assets were due after the worker stopped. The last plan called for approximately 8.65 recurring scans/minute. The run achieved 5.42 successful market scans/minute overall and 5.00 in its last 15 minutes. All 261 successful scans in this run went to first inspections.

The persisted billing ledger showed 926 accounted credits. Of 884 worker attempts, 621 served service operations and 263 served first ticker pages. The remaining 42 credits reflect opening or reconciled account usage. Across seven days, 265 positive-page scan records averaged 1.019 pages, with five extra pages and a maximum of two. The operator's eight-minute sample implies about 16.9 attempts/minute. The earlier worker did not persist duration or start-lateness distributions.

Run `npm run worker:status` for actual tier intervals, queue age, initial completions, seven-day and rolling 15-minute timings, current minute request usage, projected demand and measured service. “Overdue by full interval” counts assets at least one effective interval beyond their deadline. An empty ETA or capacity comparison means monitoring has insufficient recent samples. The completion marker is recorded once and survives restarts. The saved ingestion flag reflects configuration, independently of whether a worker holds the lease.

## Visual verification

The Exchange scanner joins each route to the asset's persisted scheduler tier. These captures use explicitly labeled browser fixtures, including two routes for one HOT asset.

[Light theme](images/scanner-tiers-light.png) · [Dark theme](images/scanner-tiers-dark.png)

## Final verification and manual restart

On 5 December at 11:11 UTC, the identity-verified status read showed no worker lease, an enabled manual-start flag, 306 completed first inspections and 926 accounted credits. The 813 due assets included 673 without a completed first inspection, 42 COLD and 98 ULTRA COLD. Public read functions returned 23 CEX venues, zero DEX venues, zero current routes and 138 stale routes. The scanner and detail returned the same coverage and scheduler tier for the sampled retained route.

Node 24.23.0 passed lint, type checking and the production build. All 42 Vitest unit and integration tests and all 11 Chromium tests passed. The database integration tests used isolated PostgreSQL with mocked provider responses. Stabilization consumed zero CoinGecko requests and required zero hosted migrations. Post-fix live throughput and a discovery ETA require measurements after an approved restart.

From the WSL repository directory, check identity and saved progress, then start the web application at `http://localhost:3000`.

```bash
nvm use
npm run db:check
npm run worker:status
npm run dev
```

After authorizing live ingestion, start the worker manually in a second terminal.

```bash
nvm use
INGEST_ENABLED=true TRADFI_ENABLED=false npm run worker
```

Use `npm run worker:status` and `npm run worker:activity` in another terminal to verify the lease, first completions, recurring updates, queue delays and ledger movement. Stop it with Ctrl-C and verify `workerLeaseHeld` returns to `false`. Each overdue asset is eligible for one current inspection. Use completed inspections and recurring updates to measure worker progress. The public route count depends on fresh comparable trades.
