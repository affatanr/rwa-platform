# RWAbit — repository instructions

RWAbit is a public, read-only Solana tokenized-stock price discrepancy scanner for the CoinGecko x Superteam Long Tail hackathon. Implement the approved product, not a generic crypto dashboard.

## Source of truth
- `docs/PRODUCT.md`: product scope, UI routes, acceptance criteria.
- `docs/MARKET-DATA.md`: provider contract, matching, calculations, quota and persistence.
- `docs/ARCHITECTURE.md`: stack, deployment, implementation and test plan.
- `docs/SUPABASE.md`: database connection, security, retention and free-tier limits.
- `docs/LOCAL-TOOLING.md`: local skills, MCP and preflight.
- `docs/DESIGN.md`: approved brand, components and UI behavior.
- `public/brand/`: approved rabbit logo; do not redesign or substitute it.
- `docs/SOURCES.md`: official references; recheck live documentation before coding.

## Workflow
Use `$rwabit-build` for implementation, `$rwabit-market-data` for data/financial logic, `$rwabit-ui` for screens and `$rwabit-quality` for verification. Use installed CoinGecko and Solana skills/MCPs, frontend-design, React best practices, web design guidelines, shadcn and Playwright when relevant. Discover actual skill/tool names; never claim a tool ran if it did not. If an MCP is unavailable, consult official docs and report the limitation. Avoid large discovery bursts. Read the relevant spec sections rather than loading every file for every small task.

For v0.2, use `rwabit-worker-scheduler` for global route seats, deduplicated stock scans, deadlines and queue fairness. Use `rwabit-api-budget` for rate windows, period accounting, reconciliation and batch cost. Use `rwabit-dex-coverage` for exact pool/mint evidence, aliases, supported quotes and backfill. Use `rwabit-operations` for read-only status, local startup and approved worker steps. Keep project skills under the existing local ignore policy. The operating procedure is in README.md and measured release evidence is in docs/V0.2-PROGRESS.md.

For v0.2.1 batch-first changes, use `rwabit-api-budget` for endpoint cost and reservations, `rwabit-dex-coverage` for discovery and proof persistence, `rwabit-worker-scheduler` for deadlines and capacity, `rwabit-market-data` for route correctness, and `rwabit-ui` for Scanner controls. Delegate only disjoint tasks to configured local subagents, then integrate and verify combined behavior in the main agent. Record progress and measured results in docs/V0.2.1-PROGRESS.md.

## Delegation

Handle trivial work directly. When delegation saves effort, give each agent one question or deliverable, the necessary paths and prior findings, and a clear stopping point. Prefer a fresh, narrow context. Keep at most three subagents active and assign each writable file to one owner at a time. Only the main agent delegates.

- Use `explorer` for targeted repository tracing, official documentation research and redacted log analysis, `test_runner` for named checks, and `documentation` for scoped documentation edits.
- Give `frontend` and `backend` isolated implementation tasks with explicit file ownership. Use `reviewer` for a focused independent review when the risk warrants it.
- The main agent owns complex architecture, security decisions, financial calculations, market identity verification, API budget invariants and final integration. Escalate to a stronger model only when a concrete blocker or risk warrants the extra cost.
- Share findings and test results before assigning follow-up work. Avoid duplicate research, scans and test runs. Ask for concise reports with file references, commands, outcomes and unresolved issues.
- Use the relevant RWAbit skills and authorized MCP tools. Delegation grants no additional permissions. Paid ingestion, hosted migrations, database resets, commits, pushes and deployments each require explicit user approval.

## Non-negotiable
- Real data in production, no fake opportunities, no fabricated addresses or trade URLs. Test fixtures are allowed only in tests or explicit, clearly marked demo mode.
- Verified publicly listed stocks with eligible Solana representations only. Exclude private and Pre-IPO instruments everywhere. Require identical canonical quotes, distinct venue families for exchange comparisons, and spot markets only. Separate same-token, cross-issuer and stock-vs-token views. Do not imply a spread is executable arbitrage.
- No trading, orders, swaps, signing transactions, account creation, notifications, leverage or smart contracts.
- Wallet optional; Portfolio reads public balances only. Never ask for a private key, seed phrase or signature.
- Secrets server/worker only; no printing, committing, transmitting to untrusted tools, or exposing API keys to frontend. Never inspect or output full .env. Never overwrite existing local secrets or config.
- No upstream API call per visitor, filter, table page, pair, chart render, or ordinary page load. One shared quota-governed ingestion pipeline. No paid service activation without explicit approval.
- Preserve history gaps and data uncertainty; show source time, stale flags and missing values. Gross from last-trade prices is indicative; net only from user-entered assumptions on same-token comparisons, never a guarantee. No automatic fee schedules.
- Make scoped changes, preserve existing work, use a lockfile, run tests/typecheck/lint/build, and summarize actual results and blockers. Do not claim deployment or live API validation unless completed.

## Local-only AI tooling and Supabase (v3)
- All `.agents/` skills (custom and third-party), `.codex/` and `skills-lock.json` stay local, ignored by Git. Do not force-add them. AGENTS.md and docs remain shareable and sufficient to understand the app without custom skills. Preserve local tooling on updates.
- Use the existing dedicated RWAbit Supabase Free project with Drizzle/postgres.js and `DATABASE_URL` from local `.env`. PostgreSQL stores shared market snapshots, cache entries, leases, and quota counters. No Data API, Supabase Auth, Docker, local Postgres, global packages, or paid infrastructure required. Read `docs/SUPABASE.md`. Validate DB identity and connectivity without revealing credentials. Only additive initial migrations on the designated new DB, no drop/reset or destructive operations without approval; use mocks or a verified, isolated `TEST_DATABASE_URL` for integration tests.
- Canonical flag `INGEST_ENABLED=false`. Keep 48h raw, 30d hourly rollups and closed routes, 7d scan logs; aggregate before cleanup, maintain quota ledger, test size/egress guards. Enforce 250/350/400 MB thresholds, no unbounded history. Prefer safe reads and cached data under pressure; stop upstream if writes cannot safely persist. All maintenance and migration tests isolated.

- Supabase MCP is optional and must be scoped to the dedicated project, read-only, with `docs,database,debugging` only. Use it for inspection/advisors, never migrations or account management. Use the optional installed `supabase-postgres-best-practices` skill for database changes. Drizzle is authoritative. Do not send credentials to MCP or query raw secret-bearing logs; use bounded redacted queries. Do not change or install global agent tooling. Do not commit or push without explicit user approval.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
