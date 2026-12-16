import {
  alpacaRead,
  AlpacaFailure,
  hasStockKeys,
  symbolBatches,
} from "./alpaca";
import type { Sql } from "postgres";
import { z } from "zod";
import type { Asset } from "../lib/model";
import {
  displayApproved,
  listingKey,
  referenceFor,
  sessionAt,
  sessionOf,
  tradingDate,
  type Calendar,
  type ReferenceState,
} from "../lib/tradfi";
import { company, preIPO } from "./eligibility";
import type { Provider } from "./budget";
import { storageHealth } from "../db/policy";
import { independentMarkets } from "../db/reads";

export const instrument = z.object({
  id: z.string().min(1),
  symbol: z.string(),
  exchange: z.string(),
  class: z.string(),
  status: z.string(),
  name: z.string().nullish(),
});
type Instrument = z.infer<typeof instrument>;
const exchanges: Record<string, string> = {
  NASDAQ: "NASDAQ",
  N: "NYSE",
  A: "AMEX",
  P: "ARCA",
  Z: "BATS",
};
export function matchesStock(
  asset: Asset,
  i: Instrument,
  uniqueListing = false,
) {
  const l = asset.listing;
  const series = (s: string) =>
    s.match(/\bclass ([a-z])\b/i)?.[1].toUpperCase();
  return !!(
    l &&
    i.name &&
    i.status === "active" &&
    i.class === "us_equity" &&
    i.symbol === asset.symbol &&
    /^[A-Z][A-Z.]{0,9}$/.test(i.symbol) &&
    exchanges[l.exchange] === i.exchange &&
    !preIPO(asset.id, i.name) &&
    !preIPO(asset.id, asset.name) &&
    company(i.name) &&
    company(i.name.replace(/\(DE\) (?=Common Stock$)/i, "")) ===
      company(l.security) &&
    (series(i.name) === series(l.security) ||
      // A bare provider company name is not contrary class evidence. Require
      // a unique active symbol, exact exchange and authoritative Class A listing.
      (uniqueListing &&
        !series(i.name) &&
        series(l.security) === "A" &&
        !/\b(?:class|cl[a-z]?|series|preferred|ETF|warrant)\b/i.test(i.name)))
  );
}
const time = z.string().datetime({ offset: true });
const price = z.number().positive().finite();
const bar = z.object({ t: time, c: price }).nullish();
export const snapshot = z.object({
  latestTrade: z.object({ t: time, p: price }).nullish(),
  dailyBar: bar,
  prevDailyBar: bar,
});
export const calendar = z
  .array(z.object({ date: z.iso.date(), open: z.string(), close: z.string() }))
  .max(40);
export function stockConfigured() {
  return displayApproved() && hasStockKeys();
}
export function stockIndex(roster: Instrument[]) {
  const symbols = new Map<string, Instrument | null>();
  const issuers = new Map<string, number>();
  for (const i of roster) {
    symbols.set(i.symbol, symbols.has(i.symbol) ? null : i);
    const name = company(i.name ?? "");
    issuers.set(name, (issuers.get(name) ?? 0) + 1);
  }
  return (a: Asset) => {
    const i = symbols.get(a.symbol);
    return i && matchesStock(a, i, issuers.get(company(i.name ?? "")) === 1)
      ? i
      : undefined;
  };
}
type Directory = {
  checked: number;
  instruments: Instrument[];
  version: number;
};
// Retain sibling classes when only one symbol is tokenized. Filtering the
// roster by ticker first would manufacture issuer uniqueness.
export function stockDirectory(roster: Instrument[], symbols: Set<string>) {
  const issuers = new Set(
    roster
      .filter((i) => symbols.has(i.symbol))
      .map((i) => company(i.name ?? ""))
      .filter(Boolean),
  );
  return roster.filter(
    (i) => symbols.has(i.symbol) || issuers.has(company(i.name ?? "")),
  );
}
type Due = { next: number; failures: number };
// One batch reservation per leader, including after restarts. No retries inside
// a reservation. The independent IEX feed never uses a CoinGecko request.
const directories = new WeakMap<Sql, Directory>();
const listings = new WeakMap<
  Sql,
  Map<string, { asset: Asset; digest: string }>
>();
export async function stockStep(
  db: Sql,
  leader: Pick<Provider, "verifyLease">,
) {
  if (!stockConfigured()) return;
  const now = Date.now();
  const reservation = await db.begin(async (tx) => {
    await leader.verifyLease(tx);
    const [row] =
      await tx`select data from rwabit.control where id='stock-job' for update`;
    const due = row?.data as Due | undefined;
    if (due && now < due.next) return { wait: due.next - now };
    await tx`insert into rwabit.control(id,data) values('stock-job',jsonb_build_object('next',${now + 60000}::bigint,'failures',${due?.failures ?? 0}::int)) on conflict(id) do update set data=excluded.data,at=now()`;
    return { failures: due?.failures ?? 0 };
  });
  if ("wait" in reservation) return Math.min(300000, reservation.wait!);
  try {
    const health = await storageHealth(db);
    if (health.pauseHistory) throw Error("Storage paused");
    const [cache] =
      await db`select (select data from rwabit.control where id='stock-calendar') calendar`;
    let cal: Calendar = cache.calendar,
      dir =
        directories.get(db) ??
        ((
          await db`select data from rwabit.control where id='stock-directory'`
        )[0]?.data as Directory | undefined);
    const metadata: Record<string, Calendar | Directory> = {};
    if (!cal || now - cal.checked >= 21600000) {
      const sessions = calendar
        .parse(
          await alpacaRead("calendar", {
            start: tradingDate(now - 10 * 86400000),
            end: tradingDate(now + 10 * 86400000),
          }),
        )
        .map(sessionOf)
        .sort((a, b) => a.open - b.open);
      cal = metadata["stock-calendar"] = { checked: now, sessions };
    }
    const clock = sessionAt(cal, now);
    if (!clock) throw Error("Session unavailable");
    if (!dir || dir.version !== 2 || now - dir.checked >= 86400000) {
      const roster = z
        .array(instrument)
        .max(50000)
        .parse(
          await alpacaRead("assets", {
            status: "active",
            asset_class: "us_equity",
          }),
        );
      const names = new Set(
        (await db`select symbol from rwabit.eligible_asset`).map(
          (a) => a.symbol,
        ),
      );
      dir = metadata["stock-directory"] = {
        checked: now,
        version: 2,
        instruments: stockDirectory(roster, names),
      };
    }

    const match = stockIndex(dir.instruments);
    const known =
      listings.get(db) ?? new Map<string, { asset: Asset; digest: string }>();
    const offered = new Map(known);
    const digests = Object.fromEntries(
      [...offered].map(([id, v]) => [id, v.digest]),
    );
    const rows =
      await db`with due as (select a.id,jsonb_build_object('id',a.id,'symbol',a.symbol,'name',a.data->'name','listing',a.data->'listing') data,
 exists(select from rwabit.market m where m.asset=a.id) monitored
 from rwabit.eligible_asset a left join rwabit.control c on c.id='stock-ref:'||a.id
 where c.at is null or (c.data->>'instrument'='' and c.data->>'mappingVersion' is distinct from '2') or c.at<${new Date(dir.checked).toISOString()}::timestamptz
 or (c.data->>'key')::jsonb is distinct from jsonb_build_array(a.id,a.symbol,a.data->'listing'->>'security',a.data->'listing'->>'exchange')
 or (c.data->>'instrument'<>'' and (c.at<${new Date(clock.active ? Math.max(clock.active.open, now - 145000) : Math.max(clock.last.close, now - 14400000)).toISOString()}::timestamptz
 or (c.data->>'reference' is null and c.at<now()-interval '5 minutes')))
 order by monitored desc,c.at nulls first,a.id limit 1500),
 hashed as materialized (select *,encode(sha256(convert_to(data::text,'UTF8')),'hex') digest from due)
 select id,monitored,case when digest is distinct from (${JSON.stringify(digests)}::text::jsonb->>id)
 then jsonb_build_object('asset',data,'digest',digest) end changed from hashed`;
    const refs: Record<string, ReferenceState> = {};
    const groups = [new Map<string, Asset[]>(), new Map<string, Asset[]>()];
    for (const row of rows) {
      const entry = row.changed ?? offered.get(row.id);
      if (!entry) throw Error("Missing listing snapshot");
      if (row.changed && Buffer.byteLength(JSON.stringify(entry)) < 4096) {
        if (known.size >= 1500 && !known.has(row.id))
          known.delete(known.keys().next().value!);
        known.set(row.id, entry);
      }
      const a = entry.asset as Asset,
        i = match(a);
      refs["stock-ref:" + a.id] = {
        mappingVersion: 2,
        key: listingKey(a),
        instrument: i?.id ?? "",
        checked: now,
        reference: null,
      };
      if (!i) continue;
      const group = groups[row.monitored ? 0 : 1];
      group.set(a.symbol, [...(group.get(a.symbol) ?? []), a]);
    }
    // A slow unmonitored batch must not cost us a successful monitored one.
    const batches = groups.flatMap((group) =>
      symbolBatches([...group.keys()]).map((symbols) => ({ group, symbols })),
    );
    let failed: unknown;
    for (let n = 0; n < batches.length; n += 3) {
      const outcomes = await Promise.allSettled(
        batches.slice(n, n + 3).map(async ({ group, symbols }) => {
          const payload = z
            .record(z.string(), z.unknown())
            .parse(
              await alpacaRead("snapshots", { symbols: symbols.join(",") }),
            );
          for (const symbol of symbols) {
            const parsed = snapshot.safeParse(payload[symbol]);
            for (const a of group.get(symbol)!) {
              const state = refs["stock-ref:" + a.id];
              state.reference = parsed.success
                ? referenceFor(parsed.data, clock, Date.now())
                : null;
            }
          }
        }),
      );
      for (const [j, out] of outcomes.entries())
        if (out.status === "rejected") {
          failed = out.reason;
          const { group, symbols } = batches[n + j];
          for (const s of symbols)
            for (const a of group.get(s)!) delete refs["stock-ref:" + a.id];
        }
    }
    // A closed session has a fixed close. Wake at the next session edge,
    // and keep checking for newly listed or previously missing references.
    const interval = clock.active ? 150000 : 300000;
    const boundary = clock.active?.close ?? clock.next.open;
    const next = Math.min(
      Date.now() + (rows.length === 1500 ? 10000 : interval),
      boundary + 1000,
    );
    await db.begin(async (tx) => {
      await leader.verifyLease(tx);
      await tx`insert into rwabit.control(id,data) select key,value from jsonb_each(${JSON.stringify({ ...refs, ...metadata, "stock-job": { next, failures: 0 } })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    });
    directories.set(db, dir);
    listings.set(db, known);
    if (failed) throw failed;
    if (Date.now() < (clock.active?.close ?? clock.next.open))
      await recordStockSamples(db, leader, clock, now);
    return Math.max(1000, next - Date.now() + 1000);
  } catch (error) {
    const failure = error instanceof AlpacaFailure ? error : null;
    const reason =
      failure?.message ?? "Invalid reference data, storage or session";
    const failures = Math.min(reservation.failures + 1, 6);
    const delay = Math.max(
      Math.min(1800000, 60000 * 2 ** failures),
      failure?.retryMs ?? 0,
      failure?.status === 401 || failure?.status === 403 ? 1800000 : 0,
    );
    await db.begin(async (tx) => {
      await leader.verifyLease(tx);
      await tx`update rwabit.control set at=now(),data=jsonb_build_object('next',${Date.now() + delay}::bigint,'failures',${failures}::int,'reason',${reason}::text) where id='stock-job'`;
    });
    console.warn("Stock feed paused.", reason, "Automatic retry scheduled.");
  }
}

// Fold the last matched observation into a five-minute slot and an hourly
// close atomically. Store USD on both sides, never treat USDT/USDC as USD.
// No transfer of full market snapshots to the worker for history collection.
async function recordStockSamples(
  db: Sql,
  leader: Pick<Provider, "verifyLease">,
  clock: NonNullable<ReturnType<typeof sessionAt>>,
  now: number,
) {
  const day = Math.floor(now / 86400000);
  await db.begin(async (tx) => {
    await leader.verifyLease(tx);
    const [lock] =
      await tx`select at from rwabit.control where id='stock-sampled' and at>now()-interval '4 minutes'`;
    if (lock) return;
    await tx`with valid as (
 select m.id, c.data->>'instrument' instrument, m.data->>'price' token, (m.data->>'at')::timestamptz traded,
 c.data->'reference'->>'price' ref,(c.data->'reference'->>'at')::timestamptz priced
 from ${independentMarkets(db)} m join rwabit.eligible_asset a on a.id=m.asset join rwabit.control c on c.id='stock-ref:'||m.asset
 where (c.data->>'key')::jsonb=jsonb_build_array(a.id,a.symbol,a.data->'listing'->>'security',a.data->'listing'->>'exchange')
 and c.data->>'instrument'<>''
 and c.at>=${new Date(now - 86400000).toISOString()}::timestamptz
 and m.venue=m.data->>'venue'
 and m.data->>'flag'='false' and m.data->>'mint'=m.mint and m.data->>'id'=m.id and m.data->>'asset'=a.id
 and exists(select 1 from jsonb_array_elements(a.tokens)t where t->>'mint'=m.mint and t->>'id'=m.data->>'coin' and t->>'issuer'=m.data->>'issuer' and t->>'symbol'=m.data->>'symbol')
 and m.observed between now()-greatest(300,2*(m.data->>'interval')::int)*interval '1 second' and now()+interval '30 seconds'
 and coalesce((m.data->>'fetched')::timestamptz,now())<=now()+interval '30 seconds'
 and (m.data->>'at')::timestamptz between now()-interval '15 minutes' and now()+interval '30 seconds'
 and (m.data->>'price')::numeric>0
 and ${
   clock.active
     ? db`c.data->'reference'->>'kind'='IEX trade' and (c.data->'reference'->>'at')::timestamptz between greatest(${new Date(clock.active.open).toISOString()}::timestamptz,now()-interval '5 minutes') and now()+interval '30 seconds'
 and abs(extract(epoch from (m.data->>'at')::timestamptz-(c.data->'reference'->>'at')::timestamptz))<=300`
     : db`c.data->'reference'->>'kind'='IEX close' and (c.data->'reference'->>'at')::timestamptz=${new Date(clock.last.close).toISOString()}::timestamptz and c.at>now()-interval '1 day'`
 }
 ) insert into rwabit.control(id,data)
 select prefix||${day}::text||':'||id||':'||instrument,jsonb_build_object(slot,jsonb_build_array(ref,token,round(extract(epoch from priced)*1000),round(extract(epoch from traded)*1000),${!clock.active}::boolean))
 from valid cross join (values ('stock-5m:',${Math.floor(now / 300000) * 300000}::text),('stock-1h:',${Math.floor(now / 3600000) * 3600000}::text)) granularity(prefix,slot)
 on conflict(id) do update set data=control.data||excluded.data,at=now()`;
    await tx`insert into rwabit.control(id,data) values('stock-sampled','{}') on conflict(id) do update set at=now()`;
  });
}
