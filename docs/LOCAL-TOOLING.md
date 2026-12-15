# RWAbit — local agent setup and preflight (v3)

## Existing tools
Node.js 24 LTS, npm, Git and the official Codex VS Code extension suffice to begin. Verify `node -v`, `npm -v`, `git --version`. Update within 24 LTS for security when practical. Codex installs application dependencies locally; no global Codex CLI, Docker, local Postgres or Supabase CLI required. Review third-party skill instructions before enabling. Install only missing skills, from the project root, without `-g`. Preserve existing skills and MCP entries.

## Supabase
Use dedicated RWAbit Free development project (Europe, Data API off, automatic public grants off, RLS auto-on if available). Copy the Session pooler URI from the dashboard’s Connect dialog into ignored `.env` as `DATABASE_URL`; use actual provided hostname and percent-encode password component once. `COINGECKO_PRO_API_KEY` is the only other initially required secret. Keep other defaults; optional migration/worker URLs fall back to DATABASE_URL when blank. `TEST_DATABASE_URL` blank unless isolated test database exists. `INGEST_ENABLED=false`, `TRADFI_ENABLED=false` until explicitly approved. Never send values in chat. See docs/SUPABASE.md and `.env.example`.

Optional official PostgreSQL skill:
```bash
npx skills add supabase/agent-skills --skill supabase-postgres-best-practices --agent codex -y
```
Use it for schema/index/query/RLS/retention guidance, not as a replacement for RWAbit specs. Existing installation need not be repeated.

Optional Supabase MCP: Dashboard > Connect > MCP, scope to RWAbit project, Read-only ON, enable only Documentation, Database, Debugging. Disable Account, Development, Functions, Branching, Feedback, Notebooks and unrelated groups. Verify the Supabase entry in the active `.codex/config.toml` uses the dashboard-generated URL with the designated `project_ref`. Authenticate with browser OAuth when prompted. Do not run the global `codex mcp add` command for this local setup. No PAT for standard OAuth. Do not add credentials to URL. Read-only constrains MCP, not SQL credentials; schema migrations remain Drizzle-only. Use safe bounded reads and advisors, do not inspect secret-bearing logs. If scope/identity differs from designated DB, do not use MCP or mutate database until resolved. No dependency on MCP for production.

## Preflight in the implementation prompt
1. Check existing local environment and installed skills and configured CoinGecko API/Docs, Solana, Playwright, optional Supabase MCP; report actual availability. Missing optional tools are nonblocking.
2. Check required env variables by presence only and safety flags; check ignored/untracked state. Never print values or whole .env. Confirm database identity with redacted read-only query. Inspect schema using SQL or scoped read-only MCP; verify no unrelated app objects. If unclear, do not mutate.
3. Check CoinGecko quota before live discovery; enforce maximum 40 initial attempts, including quota check and countable MCP data calls; stop if unknown budget. No continuous worker or external traffic from build/test.
4. Proceed with implementation using documented architecture and safe additive initial Drizzle migrations against confirmed dedicated DB; no destructive operations, no account/publishing actions. Isolated DB tests only or report skipped. No commit/push by agent without permission.

## Git boundary
All `.agents/`, `.codex/`, `skills-lock.json` and actual `.env` stay local. Public `.env.example`, specs, SVGs, AGENTS.md and application code can be tracked. Do not commit the downloaded ZIP. Remove older exceptions for any local skill/config. `git check-ignore -v .env .agents/ .codex/ skills-lock.json` and `git ls-files -- .env .agents/ .codex/ skills-lock.json` (must be empty) before staging. Review staged files privately. Commit message: `chore: initialize RWAbit project`.

The v0.2 project skills include the four general RWAbit skills and four specialized skills for scheduling, budget, DEX evidence and operations. Activation guidance is in AGENTS.md. All eight are local. To share selected guidance separately, copy the reviewed project-authored text into a tracked documentation directory. Keep the tooling directory, third-party skills, credentials and configuration under the existing ignore policy.

## Local troubleshooting

Keep exactly one active `DATABASE_URL` in the root `.env`. Node uses the last assignment, including an empty one. The read-only diagnostics can recognize a single Supabase Session pooler entry masked by a trailing blank duplicate. Delete only the empty duplicate before starting services. Write operations never use this recovery. Store diagnostics under ignored `.local/`, not the tracked `worker-status.txt`.

In fish, the npm scripts load `.env` directly. Do not source the file or put credentials on the command line.

```fish
mkdir -p .local
npm run db:check
npm run worker:status | tee .local/worker-status.txt
# Only with authorized Alpaca credentials. Sends bounded IEX and Paper requests.
env INGEST_ENABLED=false TRADFI_ENABLED=true TRADFI_DISPLAY_APPROVED=false npm run tradfi:check
```

For a timeout, check each public host without keys. Any HTTP response establishes transport. A curl exit 28 with zero connect time indicates the connection did not finish. Compare Windows and WSL on the same network and try another permitted network if both fail. Do not turn off TLS verification.

```fish
for host in data.alpaca.markets paper-api.alpaca.markets
    curl -q -4 -sS --connect-timeout 5 --max-time 10 --retry 0 -o /dev/null -w 'HTTP=%{http_code} DNS=%{time_namelookup} TCP=%{time_connect} TLS=%{time_appconnect}\n' "https://$host/"
end
```

## Operator commands

Start from the [README](../README.md) for a new installation. The worker can write retention data even with ingestion disabled. Use the database and provider commands below only on a verified target and with the corresponding approvals.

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

Use `npm run worker:activity` for recent activity. Check the lease, complete active minutes, queue delay by lane, Alpaca calls, history cursors, failures and credit ledger before, during and after an authorized run. Ctrl-C lets the worker drain outstanding work.

`INGEST_ENABLED=false npm run inventory:cross-issuer` reads the designated database in a read-only transaction and writes the ignored file `.local/cross-issuer-research-inventory.json`. It separates observed markets, proof-only pools, registry metadata and possible ticker endpoints. Keep this research snapshot local.

## Demo walkthrough

1. Open Overview and compare the two legs in Pair / Route. Select stale observations if collection is paused.
2. Exclude a venue, switch comparison modes, and open a saved route to inspect aligned price and spread history.
3. Show the asset's mint and issuer, then show the read-only portfolio flow. Obtain the wallet owner's consent before recording. Use a dedicated demo wallet and keep personal identifiers out of public footage. Include only data approved for the recording.
