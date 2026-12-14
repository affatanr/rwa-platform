import { sql } from "./client";
import { independentMarkets, independentRoutes, fresh } from "./reads";
import { alignHistory, type Sample } from "../lib/history";
import { usable } from "../lib/domain";
import type { Pair, Leg } from "../lib/model";

const step = 120000;
export async function watchlist(p: URLSearchParams) {
  const ids = [
    ...new Set((p.get("ids") || "").split(",").filter(Boolean)),
  ].slice(0, 300);
  if (!ids.length) return { items: [] };
  const db = sql(),
    stocks = p.get("kind") === "stocks",
    now = Date.now();
  const rows = stocks
    ? await db`select a.id,a.name,a.symbol,a.data->>'image' image, m.data from rwabit.eligible_asset a left join lateral (
 select data from ${independentMarkets()} im where im.asset=a.id and (data->>'flag')::boolean=false and (data->>'price')::numeric>0
 and im.mint=im.data->>'mint' and im.id=im.data->>'id' and im.venue=im.data->>'venue'
 and exists(select from jsonb_array_elements(a.tokens)t where t->>'mint'=im.mint and t->>'id'=im.data->>'coin' and t->>'issuer'=im.data->>'issuer')
 order by ((data->>'at')::timestamptz between now()-interval '15 minutes' and now()+interval '30 seconds'
 and observed between now()-greatest(300,2*(data->>'interval')::int)*interval '1 second' and now()+interval '30 seconds'
 and coalesce((data->>'fetched')::timestamptz,now())<=now()+interval '30 seconds') desc,
 (data->>'at')::timestamptz desc,id limit 1) m on true
 where a.id=any(${db.array(ids)}::text[]) and a.tokens!='[]'`
    : await db`select id,data,closed,${fresh()} as current from ${independentRoutes()} r where id=any(${db.array(ids)}::text[]) and mode='exchange'`;
  const items = rows.map((r) => {
    const pair: Pair | null = stocks ? null : r.data;
    const low: Leg | null = pair ? pair.low : r.data,
      high = pair?.high ?? null;
    return {
      id: r.id,
      asset: pair?.asset ?? r.id,
      symbol: pair?.symbol ?? r.symbol,
      name: pair?.name ?? r.name,
      image: (pair ? pair.image : r.image) ?? null,
      status: !low
        ? "Unavailable"
        : r.closed
          ? "Inactive"
          : (pair ? r.current : usable(low, now))
            ? "Current"
            : "Stale",
      at: low
        ? new Date(
            Math.min(Date.parse(low.at), Date.parse(high?.at ?? low.at)),
          ).toISOString()
        : null,
      low,
      high,
      spread: pair?.spread ?? null,
      pair,
    };
  });
  const markets = [
    ...new Set(
      items.flatMap((r) =>
        [r.low?.id, r.high?.id].filter((s): s is string => !!s),
      ),
    ),
  ];
  const end = Math.floor(now / step) * step,
    start = end - 29 * step;
  const samples = markets.length
    ? await db`select distinct on(market,floor(extract(epoch from at)/120)) market,at,price from rwabit.sample where market=any(${db.array(markets)}::text[]) and at between ${new Date(start).toISOString()}::timestamptz and now() order by market,floor(extract(epoch from at)/120),at desc`
    : [];
  const byMarket = new Map<string, Sample[]>();
  for (const s of samples) {
    const arr = byMarket.get(s.market) ?? [];
    arr.push({
      market: s.market,
      time: new Date(s.at).getTime(),
      price: s.price,
    });
    byMarket.set(s.market, arr);
  }
  return {
    items: items.map(({ pair, ...r }) => {
      const trend = Array<number | null>(30).fill(null);
      const leg = byMarket.get(r.low?.id ?? "") ?? [];
      if (pair)
        for (const point of alignHistory(
          pair,
          [...leg, ...(byMarket.get(pair.high.id) ?? [])],
          step,
        ))
          trend[(point.time - start) / step] = point.spread;
      else
        for (const point of leg)
          trend[Math.floor((point.time - start) / step)] = Number(point.price);
      return { ...r, trend };
    }),
  };
}
