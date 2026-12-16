import type { Row } from "postgres";
import { readStockBars } from "../worker/stock-history";
import Decimal from "decimal.js";
import { sql } from "./client";
import { issuerStocks } from "./cross-issuer";
import {
  pagination,
  ReadCache,
  changedRows,
  DigestReadCache,
  type DigestRow,
} from "./reads";
import { cacheTTL, guardWebRead } from "./egress";
import type { Point } from "../lib/model";
import type { StockRow, StockPage } from "../lib/stock";
import {
  displayApproved,
  listingKey,
  sessionAt,
  compareReported,
  reportedGap,
  type Calendar,
  type ReferenceState,
} from "../lib/tradfi";

const referenceSnapshots = new DigestReadCache<Row>(1, 2 * 1024 * 1024);
async function load() {
  const db = sql();
  const [stocks, rows] = await Promise.all([
    issuerStocks(undefined, true),
    referenceSnapshots.read(
      "references",
      async (known) => db<DigestRow<Row>[]>`with source as (
      select id,data from rwabit.control c where id='stock-calendar' or (id like 'stock-ref:%'
       and exists(select 1 from rwabit.market m where m.asset=substring(c.id from 11)))
      ) ${changedRows(known)}`,
    ),
  ]);
  const refs = new Map<string, ReferenceState>();
  let calendar: Calendar | undefined;
  for (const row of rows)
    if (row.id === "stock-calendar") calendar = row.data;
    else refs.set(row.id.slice(10), row.data);
  return { stocks, refs, calendar };
}
let shared:
  | {
      until: number;
      value: ReturnType<typeof load>;
      trends: Map<string, Promise<Point[]>>;
    }
  | undefined;
function source() {
  if (!shared || shared.until <= Date.now()) {
    guardWebRead(sql());
    const value = load().catch((e) => {
      if (shared?.value === value) shared = undefined;
      throw e;
    });
    shared = {
      until: Date.now() + Math.max(cacheTTL(), 60000),
      value,
      trends: new Map(),
    };
  }
  return shared;
}
function passes(row: StockRow, p: URLSearchParams) {
  const { leg, premium } = row;
  const status = p.get("status") || "current";
  if (
    status !== "all" &&
    (status === "current" ? premium === null : status !== row.status)
  )
    return false;
  if (p.get("direction") === "premium" && !(premium && +premium > 0))
    return false;
  if (p.get("direction") === "discount" && !(premium && +premium < 0))
    return false;
  if (
    p.get("exclude")?.split(",").includes(leg.venue) ||
    p.get("groups")?.split(",").includes(leg.kind)
  )
    return false;
  if (p.get("issuer") && p.get("issuer") !== leg.issuer) return false;
  if (p.get("quote") && p.get("quote") !== leg.quoteId) return false;
  for (const [field, val] of [
    ["minSpread", premium],
    ["minVolume", leg.volume],
    ["minDepth", leg.liquidity],
  ] as const) {
    const min = Number(p.get(field));
    if (min > 0 && (val == null || new Decimal(val).abs().lt(min)))
      return false;
  }
  const q = p.get("q")?.trim().toLowerCase();
  return (
    !q ||
    [row.symbol, row.name, row.issuerName, leg.symbol, leg.name, leg.quote]
      .join(" ")
      .toLowerCase()
      .includes(q)
  );
}
export function sortRows(items: StockRow[], p: URLSearchParams) {
  const sort = p.get("sort"),
    dir = p.get("dir") === "asc" ? 1 : -1;
  const get = (r: StockRow) =>
    sort === "reference"
      ? r.reference?.price
      : sort === "token"
        ? r.leg.price
        : sort === "updated"
          ? Date.parse(r.leg.at)
          : sort === "volume"
            ? r.leg.volume
            : sort === "liquidity"
              ? r.leg.liquidity
              : r.premium;
  return items.sort((a, b) => {
    if (sort === "asset")
      return a.symbol.localeCompare(b.symbol) * dir || a.id.localeCompare(b.id);
    const x = get(a),
      y = get(b);
    if (x == null || y == null)
      return Number(x == null) - Number(y == null) || a.id.localeCompare(b.id);
    return new Decimal(x).cmp(y) * dir || a.id.localeCompare(b.id);
  });
}
type Observation = [string, string, number, number, boolean];
async function series(ids: Map<string, string>, range: string, now: number) {
  const hours =
    range === "30d" ? 720 : range === "7d" ? 168 : range === "24h" ? 24 : 1;
  const hourly = hours > 24,
    step = hourly ? 3600000 : 300000;
  const start = Math.floor(now / step) * step - hours * 3600000 + step;
  const keys = new Map<string, string>();
  for (const [id, instrument] of ids)
    if (instrument)
      for (
        let day = Math.floor(start / 86400000);
        day <= Math.floor(now / 86400000);
        day++
      )
        keys.set(
          (hourly ? "stock-1h:" : "stock-5m:") +
            day +
            ":" +
            id +
            ":" +
            instrument,
          id,
        );
  const output = new Map<string, Point[]>();
  if (!keys.size) return output;
  const db = sql();
  const rows =
    await db`select id,k,v from rwabit.control cross join lateral jsonb_each(data) entry(k,v) where id=any(${db.array([...keys.keys()])}::text[]) and k::bigint between ${start} and ${now}`;
  const observations = new Map<string, Observation>();
  for (const r of rows) observations.set(keys.get(r.id) + ":" + r.k, r.v);
  for (const id of ids.keys()) {
    const points: Point[] = [];
    for (let time = start; time <= now; time += step) {
      const pair = observations.get(id + ":" + time);
      points.push(
        pair
          ? {
              time,
              low: Number(pair[0]),
              high: Number(pair[1]),
              lowTime: pair[2],
              highTime: pair[3],
              spread: Number(reportedGap(pair[1], pair[0])),
              previousClose: pair[4],
            }
          : { time, low: null, high: null, spread: null },
      );
    }
    output.set(id, points);
  }
  return output;
}
export async function stockPage(
  p: URLSearchParams,
  id?: string,
): Promise<StockPage> {
  const { page, pageSize, offset } = pagination(p);
  const result: StockPage = {
    items: [],
    total: 0,
    page,
    pageSize,
    summary: {
      stocks: 0,
      markets: 0,
      highest: null,
      lowest: null,
      session: "Unknown",
      asOf: null,
      enabled: displayApproved(),
    },
  };
  if (!result.summary.enabled) return result;
  const cache = source(),
    { stocks, refs, calendar } = await cache.value,
    now = Date.now(),
    clock = sessionAt(calendar, now);
  const info = result.summary;
  info.session = !clock ? "Unknown" : clock.active ? "Open" : "Closed";
  const identities = new Set<string>();
  const items: StockRow[] = [],
    seen = new Set<string>(),
    instruments = new Map<string, string>();
  for (const stock of stocks) {
    if (
      (id && id !== stock.id) ||
      !stock.listing ||
      Date.parse(stock.listing.expires) <= now
    )
      continue;
    const stored = refs.get(stock.id);
    const state =
      stored?.key === listingKey(stock) && stored.instrument
        ? stored
        : undefined;
    for (const leg of [...stock.markets].sort(
      (a, b) =>
        Number(a.flag) - Number(b.flag) ||
        Date.parse(b.at) - Date.parse(a.at) ||
        a.id.localeCompare(b.id),
    )) {
      if (leg.flag && !id) continue;
      const key = JSON.stringify([
        stock.id,
        leg.coin,
        leg.issuer,
        leg.mint,
        leg.venue,
        leg.quoteId,
        leg.pool ?? null,
      ]);
      if (identities.has(key)) continue;
      identities.add(key);
      const row: StockRow = {
        asset: stock.id,
        id: leg.id,
        name: stock.name,
        symbol: stock.symbol,
        image: stock.image,
        leg,
        issuerName: leg.issuerName,
        ...compareReported(leg, state, clock, now),
        trend: [],
      };
      if (!id && !passes(row, p)) continue;
      items.push(row);
      if (state) instruments.set(row.id, state.instrument);
      if (row.premium != null && row.reference) {
        seen.add(row.asset);
        info.markets++;
        if (new Decimal(row.premium).gt(info.highest ?? 0))
          info.highest = row.premium;
        if (new Decimal(row.premium).lt(info.lowest ?? 0))
          info.lowest = row.premium;
        if (!info.asOf || Date.parse(info.asOf) < Date.parse(row.reference.at))
          info.asOf = row.reference.at;
      }
    }
  }
  info.stocks = seen.size;
  result.total = items.length;
  sortRows(items, p);
  result.items = id ? items : items.slice(offset, offset + pageSize);
  {
    const missing = new Map<string, string>();
    for (const row of result.items)
      if (!cache.trends.has(row.id) && instruments.has(row.id))
        missing.set(row.id, instruments.get(row.id)!);
    if (missing.size) {
      guardWebRead(sql());
      const batch = series(missing, "1h", now);
      for (const key of missing.keys()) {
        const value = batch
          .then((rows) => rows.get(key) ?? [])
          .catch((error) => {
            if (cache.trends.get(key) === value) cache.trends.delete(key);
            throw error;
          });
        cache.trends.set(key, value);
      }
    }
    await Promise.all(
      result.items.map(async (row) => {
        row.trend =
          (await cache.trends.get(row.id))?.map((point) => point.spread) ?? [];
      }),
    );
  }
  return result;
}
const historyCache = new ReadCache(64, 4 * 1024 * 1024);
export async function stockHistory(id: string, p: URLSearchParams) {
  const market = p.get("market");
  if (!displayApproved() || !market) return null;
  const cache = source(),
    { refs } = await cache.value;
  const detail = await stockPage(new URLSearchParams(), id);
  const row = detail.items.find((r) => r.id === market),
    instrument = refs.get(id)?.instrument;
  if (!row || !instrument) return { points: [] };
  const stock = (await cache.value).stocks.find((s) => s.id === id);
  if (!stock || refs.get(id)?.key !== listingKey(stock)) return { points: [] };
  const range = ["30d", "7d", "24h"].includes(p.get("range") ?? "")
      ? p.get("range")!
      : "1h",
    now = Date.now();
  const [pairs, bars] = await Promise.all([
    range === "1h" && cache.trends.has(market)
      ? new Map([[market, await cache.trends.get(market)!]])
      : historyCache.get(
          JSON.stringify(["pairs", market, instrument, range]),
          60000,
          () => series(new Map([[market, instrument]]), range, now),
        ),
    historyCache.get(JSON.stringify(["bars", instrument, range]), 60000, () =>
      readStockBars(sql(), instrument, range, now),
    ),
  ]);
  // IEX bars supply only the stock series. Keep a gap on the token and
  // spread series unless we stored an actual timestamp-checked USD pair.
  const points = (pairs.get(market) ?? []).map((point) => {
    const bar = bars.get(point.time);
    return point.low === null && bar
      ? { ...point, low: Number(bar.price), lowTime: bar.at, stockBar: true }
      : point;
  });
  return { points };
}
