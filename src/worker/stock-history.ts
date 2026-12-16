import { createHash } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import { z } from "zod";
import {
  displayApproved,
  sessionOf,
  tradingDate,
  type Calendar,
  type Session,
} from "../lib/tradfi";
import type { Provider } from "./budget";
import {
  alpacaRead,
  AlpacaFailure,
  hasStockKeys,
  stockBatchSize,
  stockWindow,
} from "./alpaca";

const minute = 60000,
  hour = 3600000,
  day = 86400000;
type Range = "h" | "f";
type Value = [string, number];
type Member = { instrument: string; symbol: string };
type Progress = { h?: number; f?: number };
type Candidate = Member & { history: Progress | null; markets: boolean };
type Job = {
  range: Range;
  start: number;
  end: number;
  members: Member[];
  page?: string;
  pages: number;
  recent?: string[];
  next: number;
  failures: number;
};
const memberSchema = z.object({
  instrument: z.string().min(1).max(128),
  symbol: z.string().min(1).max(32),
});
const jobSchema = z.object({
  range: z.enum(["h", "f"]),
  start: z.number().finite(),
  end: z.number().finite(),
  members: z.array(memberSchema).min(1).max(1000),
  page: z.string().min(1).max(4096).optional(),
  pages: z.number().int().min(0).max(4000),
  recent: z.array(z.string().length(32)).max(16).optional(),
  next: z.number().finite(),
  failures: z.number().int().min(0).max(10),
});
const barSchema = z.object({
  t: z.string().datetime({ offset: true }),
  c: z.number().positive().finite(),
});
const pageSchema = z.object({
  bars: z.record(z.string(), z.array(barSchema).max(10000)).nullable(),
  next_page_token: z.string().min(1).max(4096).nullish(),
});
const calendarSchema = z
  .array(z.object({ date: z.iso.date(), open: z.string(), close: z.string() }))
  .max(40);
const running = new WeakSet<Sql>();
const calendars = new WeakMap<Sql, Calendar>();

export function stockBarWindow(range: string, now: number) {
  const hourly = range === "7d" || range === "30d";
  const step = hourly ? hour : 5 * minute;
  const hours =
    range === "30d" ? 720 : range === "7d" ? 168 : range === "24h" ? 24 : 1;
  return {
    hourly,
    step,
    start: Math.floor(now / step) * step - hours * hour + step,
  };
}

// Bars are USD/share from IEX, independent of all token/native-quote samples.
// The tuple keeps the original provider bar start, including when a 30-minute
// close represents a UTC hour. Missing sessions and intervals are never filled.
export function foldStockBars(
  bars: z.infer<typeof barSchema>[],
  range: Range,
  sessions: Session[],
  start: number,
  end: number,
  now: number,
) {
  const result = new Map<number, Value>();
  const width = range === "h" ? 30 * minute : 5 * minute;
  const bucket = range === "h" ? hour : width;
  for (const bar of bars) {
    const at = Date.parse(bar.t);
    if (at < start || at >= end || at + width > Math.min(end, now)) continue;
    if (!sessions.some((s) => at >= s.open && at + width <= s.close)) continue;
    const slot = Math.floor(at / bucket) * bucket;
    if (!result.has(slot) || result.get(slot)![1] <= at)
      result.set(slot, [String(bar.c), at]);
  }
  return result;
}

export async function readStockBars(
  db: Sql,
  instrument: string,
  range: string,
  now: number,
): Promise<Map<number, { price: string; at: number }>> {
  const output = new Map<number, { price: string; at: number }>();
  if (!/^[\w.-]{1,128}$/.test(instrument) || !Number.isFinite(now))
    return output;
  const { hourly, step, start } = stockBarWindow(range, now);
  const keys: string[] = [];
  for (let d = Math.floor(start / day); d <= Math.floor(now / day); d++)
    keys.push(`stock-bars-${hourly ? "1h" : "5m"}:${d}:${instrument}`);
  const rows =
    await db`select data from rwabit.control where id=any(${db.array(keys)}::text[])`;
  for (const row of rows) {
    for (const [key, tuple] of Object.entries(row.data ?? {})) {
      const slot = Number(key);
      if (
        !Number.isSafeInteger(slot) ||
        slot < start ||
        slot > now ||
        slot % step
      )
        continue;
      if (
        !Array.isArray(tuple) ||
        tuple.length !== 2 ||
        typeof tuple[0] !== "string" ||
        !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(tuple[0]) ||
        !(Number(tuple[0]) > 0) ||
        !Number.isFinite(Number(tuple[0]))
      )
        continue;
      const at = tuple[1];
      if (
        !Number.isSafeInteger(at) ||
        at < slot ||
        at >= slot + step ||
        at > now
      )
        continue;
      if (!output.has(slot) || output.get(slot)!.at <= at)
        output.set(slot, { price: tuple[0], at });
    }
  }
  return output;
}

function progressRows(members: Member[], range: Range, end: number) {
  return Object.fromEntries(
    members.map((m) => [
      "stock-history-progress:" + m.instrument,
      { [range]: end },
    ]),
  );
}

async function writeProgress(
  db: Sql,
  leader: Pick<Provider, "verifyLease">,
  values: Record<string, Progress>,
) {
  if (!Object.keys(values).length) return;
  await db.begin(async (tx) => {
    await leader.verifyLease(tx);
    await tx`insert into rwabit.control(id,data) select key,value from jsonb_each(${JSON.stringify(values)}::text::jsonb)
 on conflict(id) do update set data=control.data||excluded.data,at=now()`;
  });
}

function failureState(error: unknown, failures: number) {
  const failure = error instanceof AlpacaFailure ? error : null;
  const count = Math.min(failures + 1, 10);
  const delay = Math.max(
    Math.min(30 * minute, 1000 * 2 ** count),
    failure?.retryMs ?? 0,
    failure?.status === 401 || failure?.status === 403 ? 30 * minute : 0,
    failure?.status === 400 || failure?.status === 422 ? 6 * hour : 0,
  );
  return { failures: count, next: Date.now() + delay };
}

function cursorHash(token: string) {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

type PageWrites = (tx: TransactionSql) => Promise<unknown>[];

// Share one BEGIN/lease check/COMMIT among pages ready while the data
// connection is queued. No HTTP call runs inside a transaction. Each of the
// four slots waits for its own commit before requesting its next page.
function pageWriter(db: Sql, leader: Pick<Provider, "verifyLease">) {
  let batch: { pages: PageWrites[]; done: Promise<void> } | undefined;
  return (write: PageWrites) => {
    if (batch) {
      batch.pages.push(write);
      return batch.done;
    }
    const pages = [write];
    const done = db
      .begin(async (tx) => {
        await leader.verifyLease(tx);
        batch = undefined;
        await Promise.all(pages.flatMap((collect) => collect(tx)));
      })
      .finally(() => {
        if (batch?.pages === pages) batch = undefined;
      });
    batch = { pages, done };
    return done;
  };
}

async function page(
  db: Sql,
  leader: Pick<Provider, "verifyLease">,
  id: string,
  job: Job,
  sessions: Session[],
  commit: ReturnType<typeof pageWriter>,
) {
  try {
    // Alpaca may return far fewer than the requested 10,000 bars. Bound
    // work by batch size and detect short token cycles across restarts.
    if (job.pages >= Math.max(64, 4 * job.members.length))
      throw new AlpacaFailure("bars", "invalid response");
    const recent = job.page
      ? [...(job.recent ?? []), cursorHash(job.page)].slice(-16)
      : [];
    const response = pageSchema.parse(
      await alpacaRead("bars", {
        symbols: job.members.map((m) => m.symbol).join(","),
        timeframe: job.range === "h" ? "30Min" : "5Min",
        adjustment: "raw",
        currency: "USD",
        feed: "iex",
        start: new Date(job.start).toISOString(),
        end: new Date(job.end - 1).toISOString(),
        limit: "10000",
        sort: "asc",
        ...(job.page ? { page_token: job.page } : {}),
      }),
    );
    const bySymbol = new Map(job.members.map((m) => [m.symbol, m.instrument]));
    if (
      Object.values(response.bars ?? {}).reduce(
        (n, bars) => n + bars.length,
        0,
      ) > 10000 ||
      Object.keys(response.bars ?? {}).some((s) => !bySymbol.has(s)) ||
      (response.next_page_token &&
        recent.includes(cursorHash(response.next_page_token)))
    )
      throw new AlpacaFailure("bars", "invalid response");
    const chunks: Record<string, Record<string, Value>> = {};
    for (const [symbol, bars] of Object.entries(response.bars ?? {})) {
      const instrument = bySymbol.get(symbol)!;
      for (const [slot, value] of foldStockBars(
        bars,
        job.range,
        sessions,
        job.start,
        job.end,
        Date.now(),
      )) {
        const key = `stock-bars-${job.range === "h" ? "1h" : "5m"}:${Math.floor(slot / day)}:${instrument}`;
        (chunks[key] ??= {})[slot] = value;
      }
    }
    const next = response.next_page_token
      ? {
          ...job,
          page: response.next_page_token,
          pages: job.pages + 1,
          recent,
          failures: 0,
          next: Date.now(),
        }
      : null;
    await commit((tx) => {
      const writes: Promise<unknown>[] = [];
      // Merge by source time so a retried or partial page cannot replace a later
      // regular-session bar already committed to the same hourly bucket.
      if (Object.keys(chunks).length)
        writes.push(tx`insert into rwabit.control(id,data) select key,value from jsonb_each(${JSON.stringify(chunks)}::text::jsonb)
 on conflict(id) do update set data=(select jsonb_object_agg(k,v) from (
 select distinct on (k) k,v from (
 select key k,value v from jsonb_each(control.data) union all select key,value from jsonb_each(excluded.data)
 ) entries order by k,(v->>1)::bigint desc) latest),at=now()`);
      if (next) {
        writes.push(
          tx`update rwabit.control set data=data||${JSON.stringify({ page: next.page, pages: next.pages, recent: next.recent, failures: next.failures, next: next.next })}::text::jsonb,at=now() where id=${id}`,
        );
      } else {
        const progress = progressRows(job.members, job.range, job.end);
        writes.push(tx`insert into rwabit.control(id,data) select key,value from jsonb_each(${JSON.stringify(progress)}::text::jsonb)
 on conflict(id) do update set data=control.data||excluded.data,at=now()`);
        writes.push(tx`delete from rwabit.control where id=${id}`);
      }
      return writes;
    });
    return next;
  } catch (error) {
    console.warn(
      "IEX history page paused.",
      error instanceof AlpacaFailure
        ? error.message
        : "Storage or validation failed",
    );
    const next = { ...job, ...failureState(error, job.failures) };
    await db.begin(async (tx) => {
      await leader.verifyLease(tx);
      await tx`update rwabit.control set data=data||${JSON.stringify({ page: next.page, pages: next.pages, recent: next.recent, failures: next.failures, next: next.next })}::text::jsonb,at=now() where id=${id}`;
    });
    return next;
  }
}

// Four independent cursors. In live mode reuse validated mappings for a short
// burst instead of reloading the full roster and calendar after every page. The parent
// controls storage pressure, the shared Alpaca client controls request capacity,
// and every durable write rechecks the worker lease. Never call this from HTTP.
export async function stockHistoryStep(
  db: Sql,
  leader: Pick<Provider, "verifyLease">,
  signal?: AbortSignal,
): Promise<number> {
  if (
    signal?.aborted ||
    !displayApproved() ||
    !hasStockKeys() ||
    running.has(db)
  )
    return 30000;
  running.add(db);
  try {
    const now = Date.now();
    const capacityWait = stockWindow.waitMs("bars", now);
    if (capacityWait) return Math.max(250, capacityWait);
    const reservation = await db.begin(async (tx) => {
      await leader.verifyLease(tx);
      const [row] =
        await tx`select data from rwabit.control where id='stock-history' for update`;
      if (row?.data?.next > now)
        return { wait: row.data.next - now, failures: 0 };
      await tx`insert into rwabit.control(id,data) values('stock-history',${JSON.stringify({ next: now + 30000, failures: row?.data?.failures ?? 0 })}::text::jsonb)
 on conflict(id) do update set data=excluded.data,at=now()`;
      return { wait: 0, failures: Number(row?.data?.failures) || 0 };
    });
    if (reservation.wait) return reservation.wait;
    try {
      let calendar = calendars.get(db);
      if (
        !calendar ||
        now - calendar.checked > 6 * hour ||
        calendar.checked > now + 30000
      ) {
        const [storedCalendar] =
          await db`select data from rwabit.control where id='stock-history-calendar'`;
        calendar = storedCalendar?.data as Calendar | undefined;
      }
      if (
        !calendar ||
        now - calendar.checked > 6 * hour ||
        calendar.checked > now + 30000
      ) {
        const sessions = calendarSchema
          .parse(
            await alpacaRead("calendar", {
              start: tradingDate(now - 32 * day),
              end: tradingDate(now + 2 * day),
            }),
          )
          .map(sessionOf)
          .sort((a, b) => a.open - b.open);
        // An empty/partial calendar must never cause us to checkpoint missing
        // historical sessions as successfully fetched.
        if (
          !sessions.length ||
          sessions[0].open > now - 27 * day ||
          sessions.at(-1)!.close < now - 5 * day
        )
          throw new AlpacaFailure("calendar", "invalid response");
        calendar = { checked: now, sessions };
        await db.begin(async (tx) => {
          await leader.verifyLease(tx);
          await tx`insert into rwabit.control(id,data) values('stock-history-calendar',${JSON.stringify(calendar)}::text::jsonb)
 on conflict(id) do update set data=excluded.data,at=now()`;
        });
      }
      calendars.set(db, calendar);
      const jobIds = Array.from(
        { length: 4 },
        (_, n) => "stock-history-job:" + n,
      );
      // Validate every saved member in PostgreSQL. Returning a second full
      // roster just to construct an instrument/symbol lookup dominated reads
      // during fast pagination, even when all other instruments were caught up.
      const savedJobs = await db`with mappings as materialized (
 select a.symbol,c.data->>'instrument' instrument from rwabit.eligible_asset a
 join rwabit.control c on c.id='stock-ref:'||a.id
 where (c.data->>'key')::jsonb=jsonb_build_array(a.id,a.symbol,a.data->'listing'->>'security',a.data->'listing'->>'exchange')
 and (a.data->'listing'->>'expires')::timestamptz>now())
 select id,data,not exists(
 select 1 from jsonb_array_elements(j.data->'members') member
 where not exists(select 1 from mappings m
 where m.instrument=member->>'instrument' and m.symbol=member->>'symbol')) valid
 from rwabit.control j where id=any(${db.array(jobIds)}::text[])`;
      const jobs = new Map<string, Job>();
      const busy = new Set<string>();
      for (const row of savedJobs) {
        const job = jobSchema.parse(row.data);
        // A mapping or listing change invalidates a provider pagination token.
        // Rebuild from durable per-instrument cursors without advancing them.
        if (!row.valid) {
          await db.begin(async (tx) => {
            await leader.verifyLease(tx);
            await tx`delete from rwabit.control where id=${row.id}`;
          });
          continue;
        }
        jobs.set(row.id, job);
        for (const m of job.members) busy.add(job.range + ":" + m.instrument);
      }
      // Only transfer instruments with work outside the persisted cursors.
      // Keep the JS interval/session checks below as a second guard. New
      // instruments still get their initial empty-session checkpoint.
      const candidates =
        jobs.size === 4
          ? []
          : await db`with occupied as materialized (
 select distinct j.data->>'range' kind,member->>'instrument' instrument
 from rwabit.control j cross join lateral jsonb_array_elements(j.data->'members') member
 where j.id=any(${db.array(jobIds)}::text[]))
 select a.symbol,c.data->>'instrument' instrument,
 jsonb_strip_nulls(jsonb_build_object('f',p.data->'f','h',p.data->'h')) history,
 exists(select 1 from rwabit.market m where m.asset=a.id) markets
 from rwabit.eligible_asset a join rwabit.control c on c.id='stock-ref:'||a.id
 left join rwabit.control p on p.id='stock-history-progress:'||(c.data->>'instrument')
 where c.data->>'instrument'<>''
 and (c.data->>'key')::jsonb=jsonb_build_array(a.id,a.symbol,a.data->'listing'->>'security',a.data->'listing'->>'exchange')
 and (a.data->'listing'->>'expires')::timestamptz>now()
 and exists(select 1 from (values ('f',${5 * minute}::bigint,${day}::bigint),('h',${hour}::bigint,${30 * day}::bigint)) r(kind,width,retention)
 cross join lateral (select floor(${now}::numeric/r.width)*r.width ending) bounds
 where not exists(select 1 from occupied o where o.kind=r.kind
 and o.instrument=c.data->>'instrument')
 and (p.data->>r.kind is null or (
 greatest(bounds.ending-r.retention,(p.data->>r.kind)::numeric)<bounds.ending
 and exists(select 1 from jsonb_array_elements(${JSON.stringify(calendar.sessions)}::text::jsonb) s
 where (s->>'open')::numeric<bounds.ending
 and (s->>'close')::numeric>greatest(bounds.ending-r.retention,(p.data->>r.kind)::numeric)))))
 order by markets desc,a.id limit 5000`;
      const groups = new Map<string, Job>();
      const skips: Record<string, Progress> = {};
      const unique = new Set<string>();
      for (const row of candidates) {
        const candidate = row as Candidate;
        if (unique.has(candidate.instrument)) continue;
        memberSchema.parse(candidate);
        unique.add(candidate.instrument);
        for (const range of ["f", "h"] as const) {
          if (busy.has(range + ":" + candidate.instrument)) continue;
          const width = range === "h" ? hour : 5 * minute;
          const end = Math.floor(now / width) * width;
          const cursor = candidate.history?.[range];
          const start = Math.max(
            end - (range === "h" ? 30 * day : day),
            Number.isFinite(cursor) ? cursor! : 0,
          );
          if (start >= end) continue;
          if (!calendar.sessions.some((s) => s.open < end && s.close > start)) {
            // The existing cursor can span nights and weekends. Don't write
            // hundreds of unchanged per-instrument checkpoints every 5 min.
            if (cursor !== undefined) continue;
            (skips["stock-history-progress:" + candidate.instrument] ??= {})[
              range
            ] = end;
            continue;
          }
          const key = `${candidate.markets ? 0 : 1}:${range}:${start}:${end}`;
          const job: Job = groups.get(key) ?? {
            range,
            start,
            end,
            members: [],
            pages: 0,
            next: now,
            failures: 0,
          };
          job.members.push({
            instrument: candidate.instrument,
            symbol: candidate.symbol,
          });
          groups.set(key, job);
        }
      }
      await writeProgress(db, leader, skips);
      const pending = [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, job]) => job);
      const batchSize = Math.min(1000, Math.max(1, stockBatchSize));
      const fresh: Record<string, Job> = {};
      for (let slot = 0; slot < 4; slot++) {
        const id = "stock-history-job:" + slot;
        if (jobs.has(id) || !pending.length) continue;
        const group = pending[0];
        const members = group.members.splice(0, batchSize);
        const job = { ...group, members };
        if (!group.members.length) pending.shift();
        jobs.set(id, job);
        fresh[id] = job;
      }
      if (Object.keys(fresh).length)
        await db.begin(async (tx) => {
          await leader.verifyLease(tx);
          await tx`insert into rwabit.control(id,data) select key,value from jsonb_each(${JSON.stringify(fresh)}::text::jsonb)
 on conflict(id) do update set data=excluded.data,at=now()`;
        });
      const sessions = calendar.sessions;
      const burstStart = Date.now();
      const commit = pageWriter(db, leader);
      const settled = await Promise.allSettled(
        [...jobs].map(async ([id, job]) => {
          if (job.next > now) return job.next;
          for (let n = 0; n < 6 && !signal?.aborted; n++) {
            // Other lanes can exhaust the rolling window between pages.
            // Queuing locally is normal and must not increment retry counters.
            const wait = stockWindow.waitMs("bars", Date.now());
            if (wait) return Date.now() + wait;
            const next = await page(db, leader, id, job, sessions, commit);
            if (!next) return 0;
            job = next;
            if (
              !signal ||
              job.failures ||
              stockWindow.historyDelay > 250 ||
              Date.now() - burstStart >= 15000
            )
              break;
          }
          return job.next;
        }),
      );
      // Drain sibling commits before releasing the step or the leader.
      const results = settled.map((result) => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
      });
      const retry = results.filter((at) => at > now);
      const delay = results.some((at) => at === 0 || at <= Date.now())
        ? 250
        : retry.length
          ? Math.max(250, Math.min(300000, Math.min(...retry) - Date.now()))
          : Math.max(1000, 5 * minute - (Date.now() % (5 * minute)) + 5000);
      await db.begin(async (tx) => {
        await leader.verifyLease(tx);
        await tx`update rwabit.control set data=${JSON.stringify({ next: Date.now() + delay, failures: 0 })}::text::jsonb,at=now() where id='stock-history'`;
      });
      return delay;
    } catch (error) {
      const state = failureState(error, reservation.failures);
      await db.begin(async (tx) => {
        await leader.verifyLease(tx);
        await tx`update rwabit.control set data=${JSON.stringify(state)}::text::jsonb,at=now() where id='stock-history'`;
      });
      return Math.max(250, state.next - Date.now());
    }
  } finally {
    running.delete(db);
  }
}
