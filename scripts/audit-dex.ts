// Offline only. A diagnostic fold never creates a production identity.
import { readFileSync, writeFileSync } from "node:fs";
import { tokensOf } from "../src/worker/normalize";
import { listing } from "../src/worker/eligibility";
import { stableMints, venueFamily } from "../src/worker/quotes";
type Ticker = {
  coin_id: string;
  base: string;
  target: string;
  target_coin_id: string;
  market: { identifier: string };
  last: number;
  is_stale: boolean;
  is_anomaly: boolean;
  last_traded_at: string;
};
const source = JSON.parse(
    readFileSync(".local/audit/rwabit-demo-export.json", "utf8"),
  ),
  responses = source.responses;
const registry = new Set<string>(
  responses["/onchain/networks/solana/dexes?page=1"].data.map(
    (d: { id: string }) => d.id,
  ),
);
const documented = new Set([
  "kraken",
  "mxc",
  "gate",
  "bybit_spot",
  "kucoin",
  "bitget",
  "lbank",
  "bingx",
  "binance",
  "toobit",
  "bitrue",
  "phemex",
  "coinw",
]);
const exchangeList = new Set(
  responses["/exchanges/list"].map((v: { id: string }) => v.id),
);
const symbols = new Map<string, string>(),
  stocks = new Map<string, string>();
const scenarios: { asset: string; spread: number; dex: boolean }[] = [];
const mapping = new Map<string, Set<string>>(),
  eligible = new Set<string>();
for (const [path, body] of Object.entries(responses)) {
  if (!path.startsWith("/rwas/") || !path.includes("?tokens=true")) continue;
  const r = body as {
    id: string;
    asset_type: string;
    name: string;
    symbol: string;
    tokens: { id: string; platforms?: { solana?: string } }[];
  };
  if (r.asset_type !== "stock") continue;
  for (const t of r.tokens || []) {
    if (!t.platforms?.solana) continue;
    const set = mapping.get(t.id) ?? new Set();
    set.add(t.platforms.solana);
    mapping.set(t.id, set);
  }
  if (listing(r.id, r.name, r.symbol, Date.parse(source.fetchedAt[path])))
    for (const t of tokensOf(r, r.id)) {
      eligible.add(t.id);
      symbols.set(t.id, t.symbol.toUpperCase());
      stocks.set(t.id, r.id);
    }
}
const stats = {
  responses: Object.keys(responses).length,
  tickers: 0,
  dex: 0,
  rowCoinCaseMatches: 0,
  caseMatches: 0,
  matchedCoinIds: 0,
  strictCoinIdMatches: 0,
  eligibleMatches: 0,
  poolEvidenceResponses: Object.keys(responses).filter((p) =>
    p.includes("/pools"),
  ).length,
};
const hints = new Set<string>(),
  rawMatches = new Set<string>(),
  directions: Record<string, number> = {};
for (const [path, body] of Object.entries(responses)) {
  if (!path.startsWith("/coins/") || !path.includes("/tickers?")) continue;
  const id = path.split("/")[2],
    markets = new Map<string, Ticker>();
  for (const t of (body as { tickers: Ticker[] }).tickers) {
    stats.tickers++;
    const dex = registry.has(t.market.identifier),
      mint = [...(mapping.get(id) ?? [])].find(
        (m) => m !== t.base && m.toUpperCase() === t.base,
      );
    if (dex) {
      stats.dex++;
      if (
        [...(mapping.get(t.coin_id) ?? [])].some(
          (m) => m !== t.base && m.toUpperCase() === t.base,
        )
      ) {
        stats.rowCoinCaseMatches++;
        rawMatches.add(t.coin_id);
      }
      if (mint) {
        stats.caseMatches++;
        rawMatches.add(id);
        if (t.coin_id === id) {
          stats.strictCoinIdMatches++;
          if (eligible.has(id)) {
            stats.eligibleMatches++;
            hints.add(id);
          }
        }
      }
    }
    const quote = Object.entries(stableMints).find(([, q]) =>
      dex
        ? t.target === q.mint.toUpperCase() || t.target === q.mint
        : t.target === q.symbol,
    );
    if (
      !eligible.has(id) ||
      t.coin_id !== id ||
      !quote ||
      quote[0] !== t.target_coin_id ||
      !t.last ||
      t.is_anomaly ||
      t.is_stale ||
      t.market.identifier === "ondo_global_markets"
    )
      continue;
    if (
      !dex &&
      (!exchangeList.has(t.market.identifier) ||
        !documented.has(t.market.identifier) ||
        t.base.toUpperCase() !== symbols.get(id))
    )
      continue;
    if (dex && !mint && !mapping.get(id)?.has(t.base)) continue;
    const age =
      Date.parse(source.fetchedAt[path]) - Date.parse(t.last_traded_at);
    if (!(age >= -30000 && age <= 900000)) continue;
    markets.set(t.target_coin_id + "|" + venueFamily(t.market.identifier), t);
  }
  const rows = [...markets.values()];
  for (let i = 0; i < rows.length; i++)
    for (const b of rows.slice(i + 1)) {
      const a = rows[i];
      if (
        a.target_coin_id !== b.target_coin_id ||
        Math.abs(Date.parse(a.last_traded_at) - Date.parse(b.last_traded_at)) >
          300000
      )
        continue;
      const [lo, hi] = Number(a.last) <= Number(b.last) ? [a, b] : [b, a];
      const spread = (100 * (hi.last - lo.last)) / lo.last;
      if (spread < 0.25 || spread > 100) continue;
      const k = [
        lo.target_coin_id,
        registry.has(lo.market.identifier) ? "DEX" : "CEX",
        registry.has(hi.market.identifier) ? "DEX" : "CEX",
      ].join("/");
      scenarios.push({
        asset: stocks.get(id)!,
        spread,
        dex: k.includes("DEX"),
      });
      directions[k] = (directions[k] ?? 0) + 1;
    }
}
stats.matchedCoinIds = rawMatches.size;
console.log(
  JSON.stringify(
    {
      stats,
      backfillPriorityCoins: hints.size,
      hypotheticalDirections: directions,
      rankedAssetCounts: Object.fromEntries(
        [false, true].map((includeDEX) => {
          const ranked = scenarios
              .filter((r) => includeDEX || !r.dex)
              .sort((a, b) => b.spread - a.spread),
            hot = new Set(ranked.slice(0, 5).map((r) => r.asset)),
            warm = new Set(
              ranked
                .slice(5, 20)
                .map((r) => r.asset)
                .filter((id) => !hot.has(id)),
            );
          return [
            includeDEX ? "conditionalOnPoolProof" : "cexOnly",
            { hot: hot.size, warm: warm.size },
          ];
        }),
      ),
    },
    null,
    2,
  ),
);
if (process.argv.includes("--write-priority"))
  writeFileSync(
    "src/worker/dex-priority.json",
    JSON.stringify([...hints].sort(), null, 2) + "\n",
  );
