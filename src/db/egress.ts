import type { Sql } from "postgres";

const hour = 3600000;
type Role = "web" | "worker";
// A trailing 31 days covers every monthly anniversary without assuming the
// organization billing date. Include the partial starting hour in full.
const hours = 31 * 24;
const target = 4e9,
  allowance = 5e9;
const hourlyBudget = 4500000,
  webMax = 4250000,
  workerMax = 3450000;
const stamp = (time: number) => new Date(time).toISOString().slice(0, 13);
const prefix = "egress:v3:";
export function egressPolicy(
  bytes: number,
  elapsed: number,
  days: number,
  known = true,
  estimate = 0,
) {
  const projected = Math.ceil(
    Math.max(bytes, (bytes * days) / Math.max(1, elapsed), estimate),
  );
  const status =
    !known || projected >= 4.7e9
      ? "protective"
      : projected >= target
        ? "reduced"
        : projected >= 3e9
          ? "warning"
          : "normal";
  return {
    projected,
    status,
    ttl: { normal: 12000, warning: 30000, reduced: 60000, protective: 120000 }[
      status
    ],
  };
}
let policy = egressPolicy(0, 1, 31);
export const egressMode = () => policy.status;
export const cacheTTL = () => policy.ttl;
export const backgroundDelay = () =>
  policy.status === "protective"
    ? 300000
    : policy.status === "reduced"
      ? 60000
      : 0;

export function workerAllowance(
  webHourly: number,
  today: number,
  used: number,
) {
  // Leave room for protocol overhead, heartbeats and accounting. Never bank
  // unused hours to spend on a burst of overdue scans after downtime.
  if (
    today >= hourlyBudget * 24 ||
    used >= hourlyBudget * hours ||
    webHourly > webMax
  )
    return 0;
  return Math.max(0, Math.min(workerMax, hourlyBudget - webHourly));
}
export async function egressStatus(db: Sql, now = Date.now()) {
  const start = stamp(now - hours * hour),
    end = stamp(now),
    prev = stamp(now - hour);
  const [r] = await db`with buckets as materialized (
    select right(id,13) h, data from rwabit.control
    where id between ${prefix + start} and ${prefix + end}
  ) select
    (select min((data->>'start')::bigint) from rwabit.control where id like 'egress:v3:%') first,
    (select coalesce(sum(case when jsonb_typeof(data)='number' then data::text::bigint else (data->>'used')::bigint end),0)
     from rwabit.control where (id like 'egress:v2:%' or id ~ '^egress:[0-9]{4}-[0-9]{2}$')
      and at>=${new Date(now - hours * hour).toISOString()}::timestamptz) legacy,
    max((data->>'due')::bigint) due,max((data->>'webDue')::bigint) web_due,
    sum((data->>'worker')::bigint) worker,sum((data->>'web')::bigint) web,
    sum((data->>'workerQueries')::bigint) wq,sum((data->>'webQueries')::bigint) vq,
    sum((data->>'worker')::bigint) filter(where h>=${end.slice(0, 10)}) wt,
    sum((data->>'web')::bigint) filter(where h>=${end.slice(0, 10)}) vt,
    max((data->>'worker')::bigint) filter(where h=${end}) wc,
    max((data->>'web')::bigint) filter(where h=${end}) vc,
    max((data->>'worker')::bigint) filter(where h=${prev}) wp,
    max((data->>'web')::bigint) filter(where h=${prev}) vp from buckets`;
  const elapsed = Math.max(0, now - Number(r.first ?? now));
  const service = (role: Role, k: string) => {
    const bytes = Number(r[role] ?? 0);
    const hourly =
      elapsed < 300000
        ? null
        : Math.ceil(
            elapsed < hour
              ? (bytes * hour) / elapsed
              : Number(r[k + "c"] ?? 0) +
                  Number(r[k + "p"] ?? 0) * (1 - (now % hour) / hour),
          );
    return {
      bytes,
      statements: Number(r[k + "q"] ?? 0),
      today: Number(r[k + "t"] ?? 0),
      hourly,
    };
  };
  const web = service("web", "v"),
    worker = service("worker", "w");
  const legacy = Number(r.legacy),
    used = web.bytes + worker.bytes + legacy;
  const daily =
    web.hourly === null ? null : 24 * (web.hourly + (worker.hourly ?? 0));
  const complete = elapsed >= hours * hour;
  const plan = egressPolicy(used, 31, 31, complete, (daily ?? 0) * 31);
  const workerBytesPerHour = workerAllowance(
    web.hourly ?? 0,
    web.today + worker.today,
    used,
  );
  return {
    measurement:
      "Rolling PostgreSQL estimate only. Organization billing usage is unknown.",
    windowStartUTC: start + ":00:00Z",
    coverage: complete ? "rolling" : "partial",
    allowance,
    target,
    legacy,
    used,
    estimatedTargetRemaining: complete ? Math.max(0, target - used) : null,
    billedRemaining: null,
    pacingBudgetRemaining: Math.max(0, hourlyBudget * hours - used),
    workerBytesPerHour,
    pacedUntil: Number(r.due ?? 0),
    webPacedUntil: Number(r.web_due ?? 0),
    web,
    worker,
    daily,
    ...plan,
  };
}

const meters = new WeakMap<Sql, ReturnType<typeof createMeter>>();
// Charge every driver result, including empty results and control traffic.
// Admit a small burst, then delay new work while already started jobs drain.
export function createMeter(role: Role, statement?: () => void) {
  type Batch = { start: number; bytes: number; queries: number };
  const batches = new Map<string, Batch>();
  let db: Sql | undefined,
    timer: NodeJS.Timeout | undefined,
    writing: Promise<void> | undefined;
  const debtKey = role === "worker" ? "due" : "webDue";
  let due = 0,
    rate = workerMax,
    ready = false,
    restored = false;
  policy = egressPolicy(0, 1, 31, false);
  function count(bytes: number, queries = 0) {
    const now = Date.now(),
      date = stamp(now);
    let b = batches.get(date);
    if (!b) batches.set(date, (b = { start: now, bytes: 0, queries: 0 }));
    b.bytes += bytes;
    b.queries += queries;
    due =
      Math.max(now, due) +
      (bytes * hour) / (role === "worker" ? rate || workerMax : webMax);
    if (db && !timer && !writing) schedule();
  }
  function schedule() {
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 60000);
    timer.unref();
  }
  function apply(report: Awaited<ReturnType<typeof egressStatus>>) {
    if (
      !Number.isFinite(
        report.used +
          report.workerBytesPerHour +
          report.pacedUntil +
          report.webPacedUntil,
      )
    )
      throw Error("Invalid accounting");
    policy = report;
    rate = report.workerBytesPerHour;
    ready = true;
  }
  async function drain(conn: Sql) {
    try {
      if (!restored) {
        const saved = await egressStatus(conn);
        apply(saved);
        const debt = role === "worker" ? saved.pacedUntil : saved.webPacedUntil;
        due = Math.max(due, Date.now()) + Math.max(0, debt - Date.now());
        restored = true;
      }
      for (const [date, b] of [...batches]) {
        // Keep the batch until acknowledgement. Reads during the flush go
        // into the next delta, including the meter's own protocol traffic.
        const { bytes, queries, start } = b;
        const debit = Math.ceil(due);
        const key = role + "Queries";
        const initial = {
          start,
          [role]: bytes,
          [key]: queries,
          [debtKey]: debit,
        };
        await conn`insert into rwabit.control as c(id,data) values
          (${prefix + date},${JSON.stringify(initial)}::text::jsonb)
          on conflict(id) do update set at=now(),data=c.data||jsonb_build_object(
            'start',least((c.data->>'start')::bigint,${start}::bigint),
            ${debtKey}::text,greatest((c.data->>${debtKey})::bigint,${debit}::bigint),
            ${role}::text,coalesce((c.data->>${role})::bigint,0)+${bytes}::bigint,
            ${key}::text,coalesce((c.data->>${key})::bigint,0)+${queries}::bigint)`;
        b.bytes -= bytes;
        b.queries -= queries;
        if (!b.bytes) batches.delete(date);
      }
      apply(await egressStatus(conn));
    } catch {
      ready = false;
      policy = egressPolicy(0, 1, 31, false);
      console.warn("Egress accounting unavailable. Protective mode active.");
      if (!timer) schedule();
    }
  }
  function flush() {
    if (!db) return Promise.resolve();
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!writing)
      writing = drain(db).finally(() => {
        writing = undefined;
      });
    return writing;
  }
  function delay() {
    // Let a cold web instance fill its shared snapshots. Excess traffic
    // yields retry responses for cache misses, never stale comparisons.
    if (role === "web") return Math.max(0, Math.ceil(due - Date.now() - hour));
    if (!ready || !rate) return 60000;
    return Math.max(0, Math.min(60000, Math.ceil(due - Date.now() - 45000)));
  }
  const meter = {
    options: {
      debug: (_id: number, _sql: string, params: unknown[]) => {
        statement?.();
        count(62 + 4 * params.length, 1);
      },
      transform: {
        column: {
          from: (name: string) => {
            count(19 + Buffer.byteLength(name));
            return name;
          },
        },
        row: {
          from: <T extends Record<string, unknown>>(row: T) => {
            let size = 7;
            for (const v of Object.values(row)) {
              size += 4;
              if (v != null)
                size +=
                  v instanceof Date
                    ? 32
                    : Buffer.isBuffer(v)
                      ? 2 + 2 * v.length
                      : typeof v === "object"
                        ? Math.ceil(Buffer.byteLength(JSON.stringify(v)) * 1.1)
                        : Buffer.byteLength(String(v));
            }
            count(size);
            return row;
          },
        },
      },
    },
    register(conn: Sql) {
      meters.set(conn, meter);
    },
    activate(conn: Sql) {
      if (!db) {
        db = conn;
        schedule();
      }
    },
    delay,
    flush,
  };
  return meter;
}
export function activateEgress(db: Sql) {
  meters.get(db)?.activate(db);
}
export async function flushEgress(db: Sql) {
  await meters.get(db)?.flush();
}

export function workerDelay(db: Sql) {
  return meters.get(db)?.delay() ?? 0;
}

export class ReadBudgetExceeded extends Error {}
export function guardWebRead(db: Sql) {
  if (meters.get(db)?.delay()) throw new ReadBudgetExceeded();
}
