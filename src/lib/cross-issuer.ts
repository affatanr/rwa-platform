import Decimal from "decimal.js";
import { idFor, usable } from "./domain";
import { issuerFacility } from "./venues";
import { stableMints } from "../worker/quotes";
import { tiers } from "../worker/schedule";
import type {
  IssuerComparison,
  IssuerMarket,
  IssuerPage,
  IssuerStock,
} from "./cross-types";
import type { Leg, Token } from "./model";

// The caller supplies products from one verified listing and independently
// verified spot markets (including current pool proofs). Never join on ticker.
export function issuerMarket(
  asset: string,
  tokens: Token[],
  leg: Leg,
  now: number,
): IssuerMarket | null {
  const token = tokens.find(
    (t) =>
      t.id === leg.coin &&
      t.mint === leg.mint &&
      t.issuer === leg.issuer &&
      t.symbol === leg.symbol,
  );
  const { quoteId, nativePrice } = leg;
  if (
    !token ||
    leg.asset !== asset ||
    !leg.family ||
    leg.venue === issuerFacility ||
    (quoteId !== "usd-coin" && quoteId !== "tether") ||
    stableMints[quoteId].symbol !== leg.quote ||
    !nativePrice ||
    !Number.isFinite(+nativePrice) ||
    +nativePrice <= 0 ||
    (leg.kind === "DEX" && !leg.pool) ||
    !Number.isFinite(Date.parse(leg.at))
  )
    return null;
  return {
    ...leg,
    quoteId,
    nativePrice,
    issuerName: token.issuerName,
    status:
      leg.flag !== false ? "Flagged" : usable(leg, now) ? "Current" : "Stale",
  };
}

// Shared comparison boundary for the current snapshot and historical samples.
// Keep price basis explicit. A future normalized basis must supply its own
// evidence and timestamp-aware conversion. This one never applies a ratio.
export const reportedBasis = {
  basis: "reported-token",
  normalization: "unverified",
  price: (market: IssuerMarket) => new Decimal(market.nativePrice),
} as const;

type Match = {
  low: IssuerMarket;
  high: IssuerMarket;
  spread: Decimal;
  difference: Decimal;
};
export function bestObservation(
  markets: IssuerMarket[],
  accept?: (low: IssuerMarket, high: IssuerMarket) => boolean,
): Match | null {
  const sorted = markets
    .map((m) => ({ m, value: reportedBasis.price(m) }))
    .sort((a, b) => a.value.cmp(b.value) || a.m.id.localeCompare(b.m.id));
  let best: Match | null = null;
  // Inspect high prices in descending order. Only the first qualifying high
  // for each low can improve the maximum. Never materialize pair permutations.
  for (let i = 0; i < sorted.length - 1; i++) {
    const { m: low, value: base } = sorted[i];
    for (let j = sorted.length - 1; j > i; j--) {
      const { m: high, value } = sorted[j];
      if (
        low.issuer === high.issuer ||
        low.mint === high.mint ||
        low.coin === high.coin ||
        high.asset !== low.asset ||
        low.quoteId !== high.quoteId ||
        Math.abs(Date.parse(high.at) - Date.parse(low.at)) > 300_000 ||
        (accept && !accept(low, high))
      )
        continue;
      const difference = value.minus(base);
      if (difference.gt(base)) continue; // existing 100% outlier review guard
      const spread = difference.div(base).times(100);
      if (!best || spread.gt(best.spread))
        best = { low, high, spread, difference };
      break;
    }
  }
  return best;
}
function weaker(a: string | null, b: string | null) {
  return a == null || b == null ? null : Decimal.min(a, b).toString();
}

export function selectComparisons(
  stocks: IssuerStock[],
  p: URLSearchParams,
  {
    page,
    pageSize,
    offset,
  }: { page: number; pageSize: number; offset: number },
  now = Date.now(),
): IssuerPage {
  const excluded = new Set(p.get("exclude")?.split(",")),
    groups = new Set(p.get("groups")?.split(",")),
    selected = new Set(p.get("issuer")?.split(",").filter(Boolean));
  const query = p.get("q")?.trim().slice(0, 100).toLowerCase();
  const threshold = (key: string) => {
    const v = p.get(key);
    return v && v.length <= 64 && /^(?:\d+\.?\d*|\.\d+)$/.test(v)
      ? new Decimal(v)
      : null;
  };
  const minSpread = threshold("minSpread"),
    minVolume = threshold("minVolume"),
    minDepth = threshold("minDepth");
  const rows: IssuerComparison[] = [];
  const issuers = new Map<string, string>(),
    compared = new Set<string>();
  let markets = 0,
    highest: Decimal | null = null,
    asOf: string | null = null;
  for (const stock of stocks) {
    if (!stock.listing || !(Date.parse(stock.listing.expires) > now)) continue;
    for (const token of stock.tokens)
      issuers.set(token.issuer, token.issuerName);
    if (p.get("asset") && p.get("asset") !== stock.id) continue;
    const registeredIssuerCount = new Set(stock.tokens.map((t) => t.issuer))
      .size;
    for (const quote of ["tether", "usd-coin"]) {
      if (p.get("quote") && quote !== p.get("quote")) continue;
      const candidates = stock.markets.filter(
        (m) =>
          m.quoteId === quote &&
          m.status === "Current" &&
          usable(m, now) &&
          !groups.has(m.kind) &&
          !excluded.has(m.venue) &&
          (!selected.size || selected.has(m.issuer)) &&
          (!minVolume || (m.volume != null && minVolume.lte(m.volume))) &&
          (!minDepth ||
            [m.up, m.down].some((v) => v != null && minDepth.lte(v))),
      );
      const match = bestObservation(
        candidates,
        (l, h) =>
          (!minDepth ||
            (l.up != null &&
              h.down != null &&
              minDepth.lte(l.up) &&
              minDepth.lte(h.down))) &&
          (!query ||
            [
              stock.name,
              stock.symbol,
              l.name,
              h.name,
              l.symbol,
              h.symbol,
              l.issuerName,
              h.issuerName,
              l.issuer,
              h.issuer,
            ]
              .join(" ")
              .toLowerCase()
              .includes(query)),
      );
      if (!match || (minSpread && match.spread.lt(minSpread))) continue;
      const { low, high, spread, difference } = match;
      const seen = low.at < high.at ? low.at : high.at;
      if (!asOf || seen > asOf) asOf = seen;
      if (!highest || spread.gt(highest)) highest = spread;
      const ids = new Set(candidates.map((m) => m.issuer));
      ids.forEach((id) => compared.add(id));
      markets += candidates.length;
      rows.push({
        id: idFor("issuer", stock.id, quote),
        asset: stock.id,
        name: stock.name,
        symbol: stock.symbol,
        image: stock.image,
        mode: "issuer",
        basis: reportedBasis.basis,
        normalization: reportedBasis.normalization,
        low,
        high,
        spread: spread.toString(),
        difference: difference.toString(),
        since: null,
        seen,
        closed: null,
        partial: stock.partial,
        assetTier: stock.assetTier,
        nextDueAt: stock.nextDueAt,
        volume: weaker(low.volume, high.volume),
        depth: weaker(low.up, high.down),
        issuerCount: ids.size,
        registeredIssuerCount,
        marketCount: candidates.length,
      });
    }
  }
  const sort = p.get("sort"),
    sign = p.get("dir") === "asc" ? 1 : -1;
  const key = (r: IssuerComparison) => {
    switch (sort) {
      case "asset":
        return r.symbol;
      case "priority":
        return r.assetTier ? -tiers.findIndex((t) => t === r.assetTier) : null;
      case "next":
        return r.nextDueAt;
      case "updated":
        return r.seen;
      case "marketCount":
      case "issuerCount":
      case "depth":
      case "volume":
        return r[sort];
      default:
        return r.spread;
    }
  };
  rows.sort((a, b) => {
    const x = key(a),
      y = key(b);
    const cmp =
      x == null || y == null
        ? Number(x == null) - Number(y == null)
        : sign *
          (["asset", "next", "updated"].includes(sort ?? "")
            ? String(x).localeCompare(String(y))
            : new Decimal(x).cmp(y));
    return cmp || a.id.localeCompare(b.id);
  });
  return {
    items: rows.slice(offset, offset + pageSize),
    total: rows.length,
    page,
    pageSize,
    summary: {
      stocks: new Set(rows.map((r) => r.asset)).size,
      issuers: compared.size,
      highest: highest?.toString() ?? null,
      markets,
      asOf,
    },
    issuers: [...issuers]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
