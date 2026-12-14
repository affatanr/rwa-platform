import { isAddress } from "@solana/addresses";
import { sql } from "./client";
import { independentMarkets, pagination } from "./reads";
import { cacheTTL } from "./egress";
import { usable } from "../lib/domain";
import { issuerMarket, selectComparisons } from "../lib/cross-issuer";
import type { Sample } from "../lib/history";
import type { IssuerStock } from "../lib/cross-types";
import type { Leg, Token } from "../lib/model";
import { preIPO, supportedIssuers } from "../worker/eligibility";
import { tiers } from "../worker/schedule";
import { issuerHistory } from "../lib/cross-history";

// Read a stock once, even if it has many venues. Scope the scanner to fresh
// multi-issuer candidates, while details keep stale markets and unpriced tokens.
export async function issuerStocks(
  id?: string,
  includeSingle = false,
): Promise<IssuerStock[]> {
  const db = sql();
  const rows = await db`with products as (
    select a.id,t,count(*) over(partition by upper(t->>'mint')) owners,
    count(*) over(partition by t->>'id') mappings
    from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens) t
  ), verified as (
    select id,jsonb_agg(t order by t->>'issuer',t->>'id') tokens from products
    where owners=1 and mappings=1 and t->>'issuer'=any(${db.array(supportedIssuers)}::text[])
    group by id
  ), markets as (
    select m.asset, jsonb_agg(m.data order by m.id) legs
    from ${independentMarkets()} m
    where m.mint=m.data->>'mint' and m.id=m.data->>'id' and m.venue=m.data->>'venue'
    ${
      id !== undefined
        ? db`and m.asset=${id}`
        : includeSingle
          ? db``
          : db`and m.data->>'flag'='false'
      and (m.data->>'at')::timestamptz>=now()-interval '15 minutes'
      and m.observed>=now()-greatest(300,2*(m.data->>'interval')::int)*interval '1 second'`
    }
    group by m.asset ${id !== undefined || includeSingle ? db`` : db`having count(distinct m.data->>'issuer')>1`}
  )
  select a.id,a.name,a.symbol,a.data->>'image' image,a.data->'listing' listing,
    v.tokens, a.partial,case when a.schedule->>'assigned'='true' then a.tier end tier,
    coalesce((a.schedule->>'claimedDue')::timestamptz,a.due) due,m.legs
  from rwabit.eligible_asset a join verified v using(id)
  left join markets m on m.asset=a.id
  where ${id !== undefined ? db`a.id=${id}` : db`m.legs is not null`}`;
  const now = Date.now();
  return rows.flatMap((r) => {
    const listing = r.listing;
    const shareClass = (s: string) =>
      s.match(/\bclass ([a-z])\b/i)?.[1]?.toUpperCase();
    if (
      !listing?.security ||
      !listing.exchange ||
      preIPO(r.id, r.name) ||
      (shareClass(r.name) &&
        shareClass(r.name) !== shareClass(listing.security))
    )
      return [];
    const tokens = (r.tokens as Token[]).filter(
      (t) => isAddress(t.mint) && !preIPO(t.id, t.symbol),
    );
    if (!tokens.length) return [];
    const markets = ((r.legs ?? []) as Leg[]).flatMap(
      (l) => issuerMarket(r.id, tokens, l, now) ?? [],
    );
    return [
      {
        id: r.id,
        name: r.name,
        symbol: r.symbol,
        image: r.image,
        listing,
        tokens,
        markets,
        partial: r.partial,
        assetTier: r.tier == null ? null : tiers[r.tier],
        nextDueAt: r.due ? new Date(r.due).toISOString() : null,
      },
    ];
  });
}

// All searches, pages and filter permutations share the same short-lived
// observation read. Recheck trade and worker timestamps on each selection.
let snapshot:
  | {
      until: number;
      value: Promise<IssuerStock[]>;
      history: Map<string, Promise<Sample[]>>;
    }
  | undefined;
export async function issuerPage(
  params: URLSearchParams,
  recordRead?: (data: unknown) => Promise<void>,
) {
  if (!snapshot || snapshot.until <= Date.now()) {
    const value = issuerStocks()
      .then(async (stocks) => {
        await recordRead?.(stocks);
        return stocks;
      })
      .catch((error) => {
        if (snapshot?.value === value) snapshot = undefined;
        throw error;
      });
    snapshot = { until: Date.now() + cacheTTL(), value, history: new Map() };
  }
  const { value, history } = snapshot;
  const page = pagination(params);
  const byDuration = params.get("sort") === "sampled";
  // Duration depends on the selected legs, so rank the filtered set before
  // paging only for this explicit sort. Other views load visible history only.
  const stocks = await value;
  const result = selectComparisons(
    stocks,
    params,
    byDuration ? { ...page, offset: 0, pageSize: stocks.length * 2 } : page,
  );
  result.pageSize = page.pageSize;
  if ((!byDuration && params.get("history") !== "1") || !result.items.length)
    return result;

  // Optional columns share a single batch of 5-minute closes.
  // Cache each market for this snapshot, including in-flight and empty results.
  const missing = result.items
    .flatMap((r) => [r.low.id, r.high.id])
    .filter((id) => !history.has(id));
  if (missing.length) {
    const db = sql();
    const batch =
      db`select distinct on(market,floor(extract(epoch from at)/300)) market,at,price
      from rwabit.sample where market=any(${db.array(missing)}::text[]) and at between now()-interval '1 hour' and now()
      order by market,floor(extract(epoch from at)/300),at desc`.then(
        async (rows) => {
          await recordRead?.(rows);
          const grouped = new Map<string, Sample[]>();
          for (const r of rows) {
            const list = grouped.get(r.market) ?? [];
            list.push({
              market: r.market,
              price: r.price,
              time: new Date(r.at).getTime(),
            });
            grouped.set(r.market, list);
          }
          return grouped;
        },
      );
    for (const id of missing)
      history.set(
        id,
        batch.then((group) => group.get(id) ?? []),
      );
  }
  await Promise.all(
    result.items.map(async (row) => {
      const legs = [row.low, row.high];
      const samples = (
        await Promise.all(legs.map((l) => history.get(l.id)!))
      ).flat();
      const { points } = issuerHistory(legs, samples, 300);
      row.trend = points.map((p) =>
        p.discrepancy ? Number(p.discrepancy.spread) : null,
      );
      // Report a sampled span only when both exact current trades are present
      // in the latest aligned point. Storage pressure can pause sampling.
      const last = points.at(-1);
      row.sampledMs =
        last &&
        legs.every(
          (l) =>
            last.prices[l.coin]?.at === Date.parse(l.at) &&
            last.prices[l.coin].value === l.nativePrice,
        )
          ? (last.discrepancy?.durationMs ?? null)
          : null;
    }),
  );
  if (byDuration) {
    const sign = params.get("dir") === "asc" ? 1 : -1;
    result.items.sort((a, b) => {
      const x = a.sampledMs,
        y = b.sampledMs;
      return (
        (x == null || y == null
          ? Number(x == null) - Number(y == null)
          : sign * (x - y)) || a.id.localeCompare(b.id)
      );
    });
    result.items = result.items.slice(page.offset, page.offset + page.pageSize);
  }
  return result;
}

export async function issuerDetail(id: string) {
  const [stock] = await issuerStocks(id);
  return stock ? currentIssuerDetail(stock) : null;
}

// Revalidate the detail cache on read, including during reduced-egress mode.
// Expiry can change both the selected pair and the set of active issuers.
export function currentIssuerDetail(stock: IssuerStock, now = Date.now()) {
  if (!stock.listing || !(Date.parse(stock.listing.expires) > now)) return null;
  const markets = stock.markets.map((m) =>
    m.status === "Current" && !usable(m, now)
      ? { ...m, status: "Stale" as const }
      : m,
  );
  const p = new URLSearchParams();
  return {
    ...stock,
    markets,
    comparisons: selectComparisons(
      [{ ...stock, markets }],
      p,
      pagination(p),
      now,
    ).items,
  };
}

export async function issuerSeries(
  id: string,
  quote: string | null,
  range: string | null,
) {
  if (quote !== "usd-coin" && quote !== "tether") return null;
  const [stock] = await issuerStocks(id);
  if (!stock) return null;
  const markets = stock.markets.filter((m) => m.quoteId === quote);
  const [hours, seconds] =
    range === "7d" ? [168, 3600] : range === "1h" ? [1, 30] : [24, 300];
  const db = sql(),
    ids = db.array(markets.map((m) => m.id));
  const samples = markets.length
    ? await db`with observations as (
    select market,at,price from rwabit.sample where market=any(${ids}::text[]) and at>now()-${hours}*interval '1 hour' and at<=now()
    union all select market,last as at,close as price from rwabit.hourly where ${hours === 168} and market=any(${ids}::text[]) and last>now()-interval '7 days' and last<=now()
    ), buckets as (
    select market,at,price,floor(extract(epoch from at)/${seconds}::numeric) bucket from observations
    ) select distinct on(market,bucket) market,at,price from buckets order by market,bucket,at desc`
    : [];
  return issuerHistory(
    markets,
    samples.map((s) => ({
      market: s.market,
      time: new Date(s.at).getTime(),
      price: s.price,
    })),
    seconds,
  );
}
