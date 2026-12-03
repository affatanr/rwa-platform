# RWAbit Codex starter pack

This pack contains the approved product specification, four authored repository-scoped skills, instructions and the preserved SVG brand. It is not application source code and does not include secrets, existing MCP configuration or third-party skills.

1. Extract the ZIP in a temporary directory. Copy the contents of `RWAbit-codex-pack/` into your existing project root (including hidden `.agents/`). Merge rather than blindly replacing existing `AGENTS.md`, `.gitignore`, `.env.example`, or user files. Keep `.codex/config.toml`, `.env`, installed skills, and lockfile intact. Review any conflicts.
2. Verify the active `.gitignore` excludes `.env`, `.agents/`, `.codex/` and `skills-lock.json`. All skills (including custom RWAbit skills), `.codex/` and `skills-lock.json` remain local. Commit AGENTS.md, product docs, SVGs, application source and nonsecret `.env.example`. Verify `git check-ignore -v .agents/skills/rwabit-build/SKILL.md .codex/config.toml skills-lock.json` and `git ls-files -- .agents/ .codex/ skills-lock.json`. If tracked, remove only from index using `git rm -r --cached --ignore-unmatch -- .agents/ .codex/ skills-lock.json` and review the diff. Earlier published copies are not removed from history by this command. Use `.env.example` for the supported settings and keep actual values in the ignored `.env`.
3. Use the existing dedicated RWAbit Free Supabase project (Europe, no GitHub linking, Data API off, automatic grants off, RLS on if selectable). Follow `docs/SUPABASE.md`. Copy the Session pooler connection string from Connect and set `DATABASE_URL` in local `.env`, percent-encoding the password. Keep `INGEST_ENABLED=false`. Codex can verify connectivity and apply reviewed additive initial migrations to this designated new project. No Docker, local Postgres, Supabase CLI, or paid services required. Do not give Codex secrets in chat.
4. Optional, if not already installed, execute from project root:
```
npx skills add coingecko/skills --agent codex -y
npx skills add solana-foundation/solana-dev-skill --agent codex -y
npx skills add anthropics/skills --skill frontend-design --agent codex -y
npx skills add vercel-labs/agent-skills --skill vercel-react-best-practices --agent codex -y
npx skills add vercel-labs/agent-skills --skill web-design-guidelines --agent codex -y
npx skills add shadcn/ui --agent codex -y
npx skills add supabase/agent-skills --skill supabase-postgres-best-practices --agent codex -y
```
These are prior proposed commands; verify installer/repo availability and review third-party instructions before enabling. Do not reinstall existing skills unnecessarily. The four RWAbit skills are already present in the ZIP; do not install them via npx. Verify the Playwright MCP entry in the active `.codex/config.toml` by opening `about:blank` in the installed headless browser.
5. Reload VS Code, start a new local Codex chat in the project, confirm the four RWAbit skills are discovered. Paste the full prompt in `CODEX-START.md`. It tells Codex to plan briefly, verify APIs and implement, not just produce a plan.
6. Review generated changes and tests. In CoinGecko Dashboard > Usage Reports check current quota, key expiry and overage disabled. Enable the worker only after quota tests and explicit review. Do not expose .env or any private wallet information.

Files: docs/PRODUCT.md (scope/UI), docs/MARKET-DATA.md (API/calculation/budget), docs/ARCHITECTURE.md (stack/DB/worker/tests), docs/SUPABASE.md (connection/retention/size/egress), docs/DESIGN.md (approved visual design), docs/SOURCES.md (references), public/brand (logo assets), .agents/skills/rwabit-* (authored skills), AGENTS.md (persistent rules), CODEX-START.md (startup prompt), `.env.example` (supported settings) and `.gitignore` (local exclusions).

Version 2 foundation: `docs/SUPABASE.md` adds connection, free-tier retention, egress, migrations and safety. `INGEST_ENABLED` is the canonical worker flag (not `INGESTION_ENABLED`).

## Version 3 — final pre-launch setup
- The dedicated hosted Supabase Free database is a prerequisite for real persistence. Set only `COINGECKO_PRO_API_KEY` and `DATABASE_URL` in the ignored root `.env` for initial setup; leave defaults and optional overrides as documented. Keep ingestion and TradFi disabled. `TEST_DATABASE_URL` is optional and must never point at the application database.
- Review `docs/LOCAL-TOOLING.md`. Supabase MCP is optional, project-scoped, read-only, with `docs,database,debugging` only; use OAuth in Codex. Drizzle remains the only schema migration path. The optional PostgreSQL skill is installed locally, never committed. No Data API, public Supabase client credentials, PAT or CLI needed for the runtime.
- Check the Supabase entry in the active, ignored `.codex/config.toml`. Its dashboard-generated project scope must match `DATABASE_URL`. Keep credentials out of the configuration URL.
- Before the first commit, keep the archive outside the repo or exclude it. Check `git check-ignore -v .env .agents/ .codex/ skills-lock.json` and `git ls-files -- .env .agents/ .codex/ skills-lock.json`. The latter must be empty. If already tracked, unstage/untrack safely without deleting local files. Review the staged diff privately for secrets; if any were already published, rotate them. Commit the public docs, brand, AGENTS.md and nonsecret env template, not local skills or actual MCP config. Suggested commit: `chore: initialize RWAbit project`.
- Reload VS Code, open a fresh local Codex chat and paste CODEX-START.md. No separate preflight chat is required: the prompt integrates a safe preflight and proceeds with implementation. Existing working integrations need not be reinstalled.
