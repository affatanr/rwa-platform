// Historical analysis only. No HTTP client or database connection.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { isAddress } from "@solana/addresses";
import { listing, preIPO } from "../src/worker/eligibility";
import { legsOf, tokensOf, type Registry } from "../src/worker/normalize";
import { pairs, usable } from "../src/lib/domain";
import { lowVolume } from "../src/lib/quality";
import {
  assign,
  tiers,
  type Candidate,
  forecast,
} from "../src/worker/schedule";
import type { Asset, AssetRow, Leg, Pair } from "../src/lib/model";

type Instrument = {
  id: string;
  symbol: string;
  name: string;
  asset_type: string;
  tokens: {
    id: string;
    name: string;
    platforms: Record<string, string>;
    issuer_details: { id: string };
  }[];
  image?: { small?: string };
  tokenized_market_data?: {
    current_price?: number;
    market_cap?: number;
    total_volume?: number;
  };
};
type Ticker = {
  coin_id: string;
  base: string;
  market: { identifier: string };
  last_traded_at: string;
};
type Packet = {
  responses: Record<string, unknown>;
  fetchedAt: Record<string, string>;
  requests: number;
  errors: Record<string, string>;
  complete: boolean;
};
const path = ".local/audit/";
const exportData: Packet = JSON.parse(
  readFileSync(path + "rwabit-demo-export.json", "utf8"),
);
const { responses, fetchedAt } = exportData;
const catalog = responses["/rwas/list"] as Instrument[];
const dex = responses["/onchain/networks/solana/dexes?page=1"] as {
  data: { id: string }[];
  links: { next: string | null };
};
const exchangeIds = new Set(
  (responses["/exchanges/list"] as { id: string }[]).map((r) => r.id),
);
const registry: Registry = Object.create(null);
for (const d of dex.data) registry[d.id] = { kind: "DEX" };
// The export's exchange list alone does not classify venues. Restrict offline CEX
// evidence to exchanges with separately documented spot interfaces.
for (const [id, host] of Object.entries({
  kraken: "kraken.com",
  mxc: "mexc.com",
  gate: "gate.com",
  bybit_spot: "bybit.com",
  kucoin: "kucoin.com",
  bitget: "bitget.com",
  lbank: "lbank.com",
  bingx: "bingx.com",
  binance: "binance.com",
  toobit: "toobit.com",
  bitrue: "bitrue.com",
  phemex: "phemex.com",
  coinw: "coinw.com",
}))
  if (exchangeIds.has(id)) registry[id] = { kind: "CEX", host };
const ids = new Set<string>(),
  mints = new Set<string>(),
  issuerIds = new Set<string>(),
  missing: string[] = [];
const stats = {
  catalog: catalog.length,
  stocks: 0,
  tokenized: 0,
  solanaStocks: 0,
  explicitExcluded: 0,
  unresolvedListing: 0,
  unresolvedStructure: 0,
  listedSolana: 0,
  eligibleTokens: 0,
  rawTickers: 0,
  tokensWithTickers: 0,
  markets: 0,
  pricedStocks: 0,
  exchangeRoutes: 0,
  exchangeStocks: 0,
  crossIssuerVerified: 0,
  crossIssuerUnresolvedStocks: 0,
  crossIssuerUnresolvedPairs: 0,
  uniqueComparableStocks: 0,
  warnedRoutes: 0,
  dexCaseMismatches: 0,
};
const candidates: Candidate[] = [],
  warnings = new Map<string, number>(),
  examples: Pair[] = [],
  assets: AssetRow[] = [];
const ambiguous: string[] = [];
for (const item of catalog.filter((i) => i.asset_type === "stock")) {
  stats.stocks++;
  const key =
    "/rwas/" +
    encodeURIComponent(item.id) +
    "?tokens=true&tokenized_market_data=true";
  const detail = responses[key] as Instrument | undefined;
  if (!detail || detail.id !== item.id || !Array.isArray(detail.tokens)) {
    missing.push(key);
    continue;
  }
  if (detail.tokens.length) stats.tokenized++;
  const sol = detail.tokens.filter(
    (t) => t.platforms.solana && isAddress(t.platforms.solana),
  );
  if (!sol.length) continue;
  stats.solanaStocks++;
  const tokens = tokensOf(detail, item.id);
  const listed = listing(
    item.id,
    item.name,
    item.symbol,
    Date.parse(fetchedAt[key]),
  );
  const eligible = !!listed && tokens.length > 0 && !preIPO(item.id, item.name);
  if (preIPO(item.id, item.name)) stats.explicitExcluded++;
  else if (!listed) {
    stats.unresolvedListing++;
    if (tokens.length === 0 || ["spacex", "anthropic"].includes(item.id))
      ambiguous.push(item.id);
  } else if (!tokens.length) stats.unresolvedStructure++;
  if (eligible) {
    stats.listedSolana++;
    stats.eligibleTokens += tokens.length;
  }
  const asset: Asset = {
    id: item.id,
    name: item.name,
    symbol: item.symbol.toUpperCase(),
    image: detail.image?.small || null,
    cap: detail.tokenized_market_data?.market_cap?.toString() ?? null,
    price: detail.tokenized_market_data?.current_price?.toString() ?? null,
    volume: detail.tokenized_market_data?.total_volume?.toString() ?? null,
    change: null,
    source: fetchedAt[key],
  };
  const all: Leg[] = [];
  let asOf = 0;
  for (const t of sol) {
    ids.add(t.id);
    mints.add(t.platforms.solana);
    issuerIds.add(t.issuer_details.id);
    let rawCount = 0;
    for (let page = 1; ; page++) {
      const k =
          "/coins/" +
          t.id +
          "/tickers?page=" +
          page +
          "&dex_pair_format=contract_address",
        r = responses[k] as { tickers: Ticker[] } | undefined;
      if (!r || !Array.isArray(r.tickers)) {
        missing.push(k);
        break;
      }
      rawCount += r.tickers.length;
      const at = fetchedAt[k];
      asOf = Math.max(asOf, Date.parse(at));
      for (const tick of r.tickers)
        if (
          registry[tick.market.identifier]?.kind === "DEX" &&
          tick.coin_id === t.id &&
          tick.base !== t.platforms.solana &&
          tick.base === t.platforms.solana.toUpperCase()
        )
          stats.dexCaseMismatches++;
      if (eligible)
        all.push(...legsOf(r.tickers, item.id, tokens, registry, at, 120));
      if (r.tickers.length < 100) break;
    }
    stats.rawTickers += rawCount;
    if (rawCount) stats.tokensWithTickers++;
  }
  if (!eligible) continue;
  const good = all.filter((l) => usable(l, asOf));
  const matches = pairs(asset, good, false, asOf, 0);
  const visible = matches.filter((r) => +r.spread >= 0.25);
  const warned = matches.filter((r) =>
    lowVolume(r.low.volume, r.high.volume),
  ).length;
  let unresolved = 0;
  for (let i = 0; i < good.length; i++)
    for (const b of good.slice(i + 1)) {
      const a = good[i];
      if (
        a.mint !== b.mint &&
        a.issuer !== b.issuer &&
        a.quoteId === b.quoteId &&
        Math.abs(Date.parse(a.at) - Date.parse(b.at)) <= 300000 &&
        (!a.unit || !b.unit)
      )
        unresolved++;
    }
  stats.markets += good.length;
  if (good.length) stats.pricedStocks++;
  stats.crossIssuerUnresolvedPairs += unresolved;
  if (unresolved) stats.crossIssuerUnresolvedStocks++;
  const ex = matches.filter((r) => r.mode === "exchange");
  stats.exchangeRoutes += ex.length;
  if (ex.length) stats.exchangeStocks++;
  stats.crossIssuerVerified += matches.length - ex.length;
  if (matches.length) stats.uniqueComparableStocks++;
  stats.warnedRoutes += warned;
  warnings.set(item.id, warned);
  candidates.push({
    id: item.id,
    tier: 4,
    markets: good.length,
    routes: matches.length,
    spread: matches.length ? Math.max(...matches.map((r) => +r.spread)) : null,
    validUntil: 1,
  });
  examples.push(...visible);
  assets.push({
    ...asset,
    tokens,
    scanned: new Date(asOf).toISOString(),
    partial: false,
    venues: new Set(good.map((l) => l.venue)).size,
    spread: null,
  });
}
const tierMap = assign(candidates, 1);
const distribution = tiers.map((tier, i) => {
  const names = [...tierMap].filter((x) => x[1] === i).map((x) => x[0]);
  return {
    tier,
    assets: names.length,
    warnedAssets: names.filter((id) => warnings.get(id)).length,
    warnedRoutes: names.reduce((s, id) => s + (warnings.get(id) ?? 0), 0),
  };
});
const plan = forecast(
  distribution.map((t) => t.assets),
  [1, 1, 1, 1, 1],
  0,
  500000,
  0,
  31 * 86400000,
  0,
  0,
);
const report = {
  stats,
  attempts: exportData.requests,
  saved: Object.keys(responses).length,
  knownErrors: Object.keys(exportData.errors),
  dexFinal: dex.links.next === null,
  missing: missing.length,
  uniqueTokenIds: ids.size,
  uniqueMints: mints.size,
  issuers: issuerIds.size,
  ambiguous,
  visibleRoutes: examples.length,
  distribution,
  illustrativePlan: plan,
};
mkdirSync(path, { recursive: true });
writeFileSync(
  path + "coverage-analysis.json",
  JSON.stringify({ report, missing, assets, pairs: examples }, null, 2),
);
console.log(JSON.stringify(report, null, 2));
if (missing.length || dex.links.next !== null) process.exitCode = 1;
