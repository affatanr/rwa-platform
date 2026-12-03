# References (verified public documentation; recheck during implementation)
- Hackathon: https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data
- CoinGecko RWA overview: https://docs.coingecko.com/reference/rwa-overview
- Stock catalog: https://docs.coingecko.com/reference/rwas-markets
- Asset/token platforms: https://docs.coingecko.com/reference/rwas-id
- Tickers: https://docs.coingecko.com/reference/rwas-id-tickers
- API usage: https://docs.coingecko.com/reference/api-usage
- Developer dashboard: https://www.coingecko.com/en/developers/dashboard
- Usage reports: https://support.coingecko.com/articles/8955212165-how-to-check-your-api-usage
- Usage credit accounting: https://support.coingecko.com/articles/1864417806-how-does-coingecko-api-count-the-api-usage-credit
- Pricing/limits: https://www.coingecko.com/en/api/pricing
- CoinGecko Codex: https://docs.coingecko.com/ai-integration/openai-codex
- CoinGecko skill: https://github.com/coingecko/skills
- Solana: https://solana.com/developers/docs/intro/coding-with-agents
- Alpaca Market Data: https://docs.alpaca.markets/us/docs/about-market-data-api
- OpenAI skills: https://developers.openai.com/codex/skills
- AGENTS.md: https://developers.openai.com/codex/guides/agents-md
- UI: https://www.coingecko.com/en/rwa ; https://www.coingecko.com/
- Route table inspiration: https://uainvest.com.ua/arbitrage ; https://uainvest.com.ua/arbitrage/ace-bybit-swap-binance-swap
- Reference row showing stacked exchange names/prices: https://uainvest.com.ua/arbitrage?coin=wti

The public ticker docs establish 100 items/page, issuer/exchange filters, depth and pair format, but not actual coverage for your account or executable prices. The markets docs establish stock filtering and up to 250 items/page, aggregate tokenized price not underlying stock. Asset docs establish platform and issuer fields. Uainvest main/detail dynamic contents did not fully load; indexed filtered page confirms the combined route column. The design specification incorporates the user's explicit requirements and original approved vector, not copied site styling. No live key was provided or used in preparing this pack; verification, entitlements, broker redistribution, actual freshness and deployment are implementation tasks.

## Supabase v2 references
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/database/drizzle
- https://supabase.com/docs/guides/database/secure-data
- https://supabase.com/docs/guides/platform/database-size
- https://supabase.com/docs/guides/storage/serving/bandwidth
- https://supabase.com/docs/guides/platform/free-project-pausing
- https://supabase.com/pricing
Free quota 500 MB database and 5 GB uncached egress are plan constraints; disk allocation and database quota are distinct. Verify project dashboard and actual usage; no live DB connection was used in preparing the pack.

## Supabase agent tooling v3
- https://supabase.com/docs/guides/ai-tools/mcp — project scoping, read-only, feature groups and authentication.
- https://github.com/supabase/agent-skills — local agent skill installation.
- https://github.com/supabase/agent-skills/tree/main/skills/supabase-postgres-best-practices — PostgreSQL skill.
