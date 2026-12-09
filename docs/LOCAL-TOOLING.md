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
