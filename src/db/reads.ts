import { localHistoryMarket } from "./market-history";
import { currentRoute, currentDexLeg } from "./route-policy";
import { issuerFacility } from "../lib/venues";
import { tiers } from "../worker/schedule";
import { sql } from "./client";
import type { Leg, Pair, AssetRow, Summary, Token } from "../lib/model";
import type { Row } from "postgres";
import { alignHistory, type Sample } from "../lib/history";
const perPage = (p: URLSearchParams) =>
  [25, 50, 100].includes(Number(p.get("pageSize")))
    ? Number(p.get("pageSize"))
    : 25;
export function pagination(p: URLSearchParams) {
  const page = Math.min(
    10000,
    Math.max(1, parseInt(p.get("page") || "1") || 1),
  );
  const pageSize = perPage(p);
  return { page, pageSize, offset: (page - 1) * pageSize };
}
const iso = (v: Date | string) => new Date(v).toISOString();
export function routeRow(r: Row): Pair {
  return {
    ...r.data,
    tier: r.route_tier ?? "COLD",
    routeTier: r.route_tier ?? "COLD",
    assetTier: r.asset_tier == null ? null : tiers[r.asset_tier],
    nextDueAt: r.next_due ? iso(r.next_due) : null,
    partial: Boolean(r.data.partial || (!r.closed && r.asset_partial)),
    since: iso(r.since),
    seen: iso(r.seen),
    closed: r.closed ? iso(r.closed) : null,
  };
}
export const independentMarkets = () =>
  sql()`(select * from rwabit.eligible_market where venue<>${issuerFacility} and data->>'quoteId' in ('usd-coin','tether') and ${currentDexLeg(sql(), sql()`data`)})`;
export const independentRoutes = () =>
  sql()`(select * from rwabit.eligible_route where data->'low'->>'venue'<>${issuerFacility} and data->'high'->>'venue'<>${issuerFacility})`;
const routesWithCoverage = () =>
  sql()`(select r.*,coalesce((a.schedule->>'claimedDue')::timestamptz,a.due) next_due,case when ${currentRoute(sql())} then coalesce((select data->>r.id from rwabit.control where id='route-priorities'),'COLD') else 'COLD' end route_tier, a.partial as asset_partial,
    case when a.schedule->>'assigned'='true' then a.tier end as asset_tier
    from ${independentRoutes()} r join lateral (select partial,tier,schedule,due from rwabit.asset where id=r.asset) a on true)`;
export const fresh = () => currentRoute(sql());
export async function summary(): Promise<Summary> {
  const db = sql();
  const [r] =
    await db`select (select count(*)::int from rwabit.eligible_asset where tokens!='[]') as stocks,(select count(distinct venue)::int from ${independentMarkets()} market_rows) as venues,count(*)::int as opportunities,max(spread) filter(where mode='exchange') as highest,(select max(scanned) from rwabit.eligible_asset) as stamp,(select count(*)::int from rwabit.eligible_asset where scanned>now()-interval '1 hour') as scanned,(select count(*)::int from rwabit.eligible_asset where partial and scanned is not null) as partial from ${independentRoutes()} r where ${fresh()}`;
  return {
    stocks: r.stocks,
    venues: r.venues,
    opportunities: r.opportunities,
    highest: r.highest,
    asOf: r.stamp ? iso(r.stamp) : null,
    scanned: r.scanned,
    partial: r.partial,
  };
}
export async function venues() {
  return sql()`select distinct on(venue) venue as id,data->>'name' as name,data->>'kind' as kind from ${independentMarkets()} market_rows order by venue,observed desc`;
}
export async function opportunities(p: URLSearchParams) {
  const db = sql(),
    { page, pageSize, offset } = pagination(p);
  const filters = [db`mode=${p.get("mode") || "exchange"}`];
  if (p.get("priority")) filters.push(db`route_tier=${p.get("priority")!}`);
  if (p.get("quote"))
    filters.push(db`data->'low'->>'quoteId'=${p.get("quote")!}`);
  if (p.get("hideLow") === "true")
    filters.push(
      db`not (coalesce((data->'low'->>'volume')::numeric<2000,false) or coalesce((data->'high'->>'volume')::numeric<2000,false))`,
    );
  const status = p.get("status");
  if (status === "closed") filters.push(db`closed is not null`);
  else if (status === "stale")
    filters.push(db`closed is null and not (${fresh()})`);
  else filters.push(fresh());
  if (p.has("asset")) filters.push(db`asset=${p.get("asset")!}`);
  if (p.has("ids"))
    filters.push(
      db`id=any(${db.array((p.get("ids") || "").split(",").slice(0, 300))}::text[])`,
    );
  if (p.get("q"))
    filters.push(
      db`concat_ws(' ',data->>'name',data->>'symbol',data->'low'->>'name',data->'high'->>'name',data->'low'->>'issuer',data->'high'->>'issuer',data->'low'->>'symbol',data->'high'->>'symbol') ilike ${"%" + p.get("q")!.slice(0, 100) + "%"}`,
    );
  for (const side of ["low", "high"]) {
    for (const [key, prop] of [
      ["exclude", "venue"],
      ["groups", "kind"],
    ])
      if (p.get(key))
        filters.push(
          db`not ((data->${side}::text->>${prop}::text)=any(${db.array(p.get(key)!.split(",").slice(0, 300))}::text[]))`,
        );
  }
  if (p.get("issuer"))
    filters.push(
      db`(data->'low'->>'issuer'=${p.get("issuer")!} or data->'high'->>'issuer'=${p.get("issuer")!})`,
    );
  for (const [key, col] of [
    ["minSpread", db`spread`],
    ["minVolume", db`(data->>'volume')::numeric`],
    ["minDepth", db`(data->>'depth')::numeric`],
    ["minDuration", db`extract(epoch from seen-since)/60`],
  ] as const) {
    const v = p.get(key);
    if (v && Number.isFinite(Number(v))) filters.push(db`${col}>=${Number(v)}`);
  }
  if (p.get("age") && Number(p.get("age")) > 0)
    filters.push(
      db`least((data->'low'->>'at')::timestamptz,(data->'high'->>'at')::timestamptz)>=now()-${Math.min(1440, Number(p.get("age")))}*interval '1 minute'`,
    );
  const by = {
    asset: db`data->>'symbol'`,
    volume: db`(data->>'volume')::numeric`,
    depth: db`(data->>'depth')::numeric`,
    duration: db`seen-since`,
    priority: db`case route_tier when 'HOT' then 3 when 'WARM' then 2 else 1 end`,
    next: db`next_due`,
    updated: db`seen`,
    spread: db`spread`,
    net: db`spread`,
  };
  const sort = p.get("sort") || "spread";
  const where = filters.reduce((a, b) => db`${a} and ${b}`);
  const rows =
    await db`select r.*,count(*) over() as total from ${routesWithCoverage()} r where ${where} order by ${Object.hasOwn(by, sort) ? by[sort as keyof typeof by] : by.spread} ${p.get("dir") === "asc" ? db`asc` : db`desc`} nulls last,id limit ${pageSize} offset ${offset}`;
  const total = Number(
    rows[0]?.total ||
      (offset
        ? (
            await db`select count(*)::int as n from ${routesWithCoverage()} r where ${where}`
          )[0].n
        : 0),
  );
  const items = rows.map(routeRow);
  const keys = [...new Set(items.flatMap((p) => [p.low.id, p.high.id]))];
  const trendRows = keys.length
    ? await db`select distinct on (market,floor(extract(epoch from at)/300)) market,at,price from rwabit.sample where market=any(${db.array(keys)}::text[]) and at>now()-interval '1 hour' order by market,floor(extract(epoch from at)/300),at desc`
    : [];
  const byMarket = new Map<string, Sample[]>();
  for (const s of trendRows) {
    const bucket = byMarket.get(s.market) || [];
    bucket.push({
      market: s.market,
      time: new Date(s.at).getTime(),
      price: s.price,
    });
    byMarket.set(s.market, bucket);
  }
  return {
    items: items.map((p) => ({
      ...p,
      trend: alignHistory(
        p,
        [...(byMarket.get(p.low.id) || []), ...(byMarket.get(p.high.id) || [])],
        300000,
      ).map((i) => i.spread),
    })),
    total,
    page,
    pageSize,
  };
}
export async function route(id: string) {
  const [r] =
    await sql()`select * from ${routesWithCoverage()} r where id=${id}`;
  return r ? routeRow(r) : null;
}
export async function catalogPage(p: URLSearchParams) {
  const db = sql(),
    { page, pageSize, offset } = pagination(p);
  const search = "%" + (p.get("q") || "").slice(0, 100) + "%";
  const ids = p.has("ids")
    ? db`and a.id=any(${db.array((p.get("ids") || "").split(",").slice(0, 300))}::text[])`
    : db``;
  const by = {
    name: db`a.name`,
    symbol: db`a.symbol`,
    price: db`(a.data->>'price')::numeric`,
    cap: db`(a.data->>'cap')::numeric`,
    volume: db`(a.data->>'volume')::numeric`,
    spread: db`spread`,
  };
  const priority = tiers.findIndex((t) => t === p.get("priority"));
  const extra = db`${priority < 0 ? db`` : db`and a.tier=${priority} and a.schedule->>'assigned'='true'`} ${p.get("issuer") ? db`and exists(select 1 from jsonb_array_elements(a.tokens)t where t->>'issuer'=${p.get("issuer")!})` : db``}`;
  const sort = p.get("sort") || "cap";
  const rows =
    await db`select a.*,count(*) over() as total,(select count(distinct venue)::int from ${independentMarkets()} m where m.asset=a.id) as venues,(select max(spread) from ${independentRoutes()} r where asset=a.id and mode='exchange' and ${fresh()}) as spread from rwabit.eligible_asset a where tokens!='[]' and (a.name ilike ${search} or a.symbol ilike ${search}) ${ids} ${extra} order by ${Object.hasOwn(by, sort) ? by[sort as keyof typeof by] : by.cap} ${p.get("dir") === "asc" ? db`asc` : db`desc`} nulls last,a.id limit ${pageSize} offset ${offset}`;
  return {
    items: rows.map(
      (r) =>
        ({
          ...r.data,
          tokens: r.tokens,
          assetTier: r.schedule?.assigned ? tiers[r.tier] : null,
          nextDueAt: r.schedule?.claimedDue ?? (r.due ? iso(r.due) : null),
          scanned: r.scanned,
          partial: r.partial,
          venues: r.venues,
          spread: r.spread,
        }) as AssetRow,
    ),
    total: Number(rows[0]?.total || 0),
    page,
    pageSize,
  };
}
export async function asset(id: string) {
  const db = sql();
  const [a] =
    await db`select data,tokens,scanned,partial from rwabit.eligible_asset where id=${id} and tokens!='[]'`;
  if (!a) return null;
  const rows =
    await db`select data from ${independentMarkets()} market_rows where asset=${id} order by observed desc,id limit 100`;
  return {
    ...a.data,
    tokens: a.tokens as Token[],
    scanned: a.scanned,
    partial: a.partial,
    markets: rows.map((r) => r.data as Leg),
  };
}
export async function aggregate(id: string) {
  const db = sql(),
    m = await localHistoryMarket(db, id);
  if (m) {
    const raw =
      await db`select distinct on(floor(extract(epoch from at)/600)) at,price from rwabit.sample where market=${m.id} and at>now()-interval '48 hours' order by floor(extract(epoch from at)/600),at desc`;
    return {
      prices: raw.map((s) => [new Date(s.at).getTime(), Number(s.price)]),
      asOf: raw.at(-1)?.at,
      basis:
        m.venue + " · " + m.symbol + "/" + m.quote + " · observed last trades",
      unit: m.quote,
    };
  }
  const [r] =
    await sql()`select data,at from rwabit.control where id=${"chart:" + id} and exists(select 1 from rwabit.eligible_asset where id=${id})`;
  return r ? { prices: r.data, asOf: r.at } : { prices: [], asOf: null };
}
export async function history(id: string, range: string) {
  const r = await route(id);
  if (!r) return null;
  const hours = range === "7d" ? 168 : range === "24h" ? 24 : 1;
  const db = sql();
  const cadence = Math.min(r.low.interval, r.high.interval);
  const seconds =
    hours === 168
      ? 3600
      : Math.min(
          hours === 24 ? 1800 : 300,
          Math.max(
            hours === 24 ? 300 : 15,
            Number.isFinite(cadence) ? cadence : 60,
          ),
        );
  const rows =
    await db`with bucketed as (select market,at,price,floor(extract(epoch from at)/${seconds}::numeric) as bucket from rwabit.sample where market in (${r.low.id},${r.high.id}) and at>now()-${hours}*interval '1 hour'), raw as (select distinct on(market,bucket) market,at,price from bucketed order by market,bucket,at desc)
 select market,at,price from raw union all select market,last as at,close as price from rwabit.hourly where ${hours === 168} and market in (${r.low.id},${r.high.id}) and hour>=now()-interval '7 days' order by at limit 1100`;
  return {
    points: alignHistory(
      r,
      rows.map((s) => ({
        market: s.market,
        time: new Date(s.at).getTime(),
        price: s.price,
      })) as Sample[],
      seconds * 1000,
    ),
    resolution: seconds,
    range,
  };
}
