import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "postgres";
import { storageMode } from "../db/maintenance";
import { billingPeriod, periodCap } from "./schedule";
export function allowed(limit: number, used: number) {
  return (
    Number.isSafeInteger(used) &&
    used >= 0 &&
    Number.isSafeInteger(limit) &&
    used + 1 <= periodCap(limit)
  );
}
const int = (key: string, defaultValue: number, max: number) => {
  const n = Number(process.env[key] || defaultValue);
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw Error("Invalid budget setting");
  return n;
};
export function workingRate(
  confirmed: number,
  cap = Number(process.env.RWABIT_RPM_CAP || Number.MAX_SAFE_INTEGER),
  recovery = 1,
) {
  if (
    !Number.isInteger(cap) ||
    cap <= 0 ||
    !Number.isFinite(confirmed) ||
    confirmed < 1
  )
    throw Error("Invalid budget setting");
  return Math.max(
    1,
    Math.min(
      cap,
      Math.floor(confirmed * 0.9 * Math.max(0.25, Math.min(1, recovery))),
    ),
  );
}
export function endpointName(path: string) {
  if (path === "/key") return "key";
  if (path.includes("/onchain/pools/megafilter")) return "poolFilter";
  if (
    path.includes("/onchain/") &&
    path.includes("/tokens/") &&
    path.includes("/trades")
  )
    return "dexTokenTrades";
  if (path.includes("/pools/multi/")) return "poolBatch";
  if (path.includes("/categories/") && path.includes("/pools?"))
    return "poolCategory";
  if (path.includes("/tokens/multi/")) return "tokenBatch";
  if (path.includes("/pools?")) return "poolDiscovery";
  if (path.includes("/market_chart")) return "chart";
  if (path.includes("/tickers?"))
    return path.startsWith("/coins/")
      ? "coinTickers"
      : path.startsWith("/exchanges/")
        ? "exchangeBatch"
        : "rwaTickers";
  return "metadata";
}
export function capabilityScope() {
  const key = process.env.COINGECKO_PRO_API_KEY;
  if (!key) return "";
  return createHash("sha256")
    .update(billingPeriod().key)
    .update(":")
    .update(key)
    .digest("hex");
}
export class Provider {
  attempts = 0;
  blocked = false;
  constructor(
    private db: Sql,
    private smoke = false,
    private leaderPid?: number,
    private maxAttempts = Infinity,
  ) {}
  async verifyLease(tx: Pick<Sql, "unsafe">) {
    if (this.leaderPid === undefined) return;
    const rows = await tx.unsafe(
      "select 1 from pg_locks where locktype=$1 and classid=0 and objid=7340023 and objsubid=1 and granted and pid=$2 and database=(select oid from pg_database where datname=current_database())",
      ["advisory", this.leaderPid],
    );
    if (!rows.length) {
      this.blocked = true;
      throw Error("Worker lease lost");
    }
  }
  private pending = new Map<string, Promise<unknown>>();
  private local = new AsyncLocalStorage<{ attempts: number }>();
  scoped<T>(run: () => Promise<T>) {
    return this.local.run({ attempts: 0 }, run);
  }
  get jobAttempts() {
    return this.local.getStore()?.attempts ?? this.attempts;
  }
  async get(path: string) {
    const pending = this.pending.get(path);
    if (pending) return pending;
    if (this.attempts >= this.maxAttempts)
      throw Error("Bounded verification request limit");
    const task = this.request(path);
    this.pending.set(path, task);
    try {
      return await task;
    } finally {
      this.pending.delete(path);
    }
  }
  private async request(path: string) {
    if (
      this.blocked ||
      !process.env.COINGECKO_PRO_API_KEY ||
      !path.startsWith("/") ||
      path.startsWith("//")
    )
      throw Error("Provider unavailable");
    const expiry = process.env.COINGECKO_ACCESS_EXPIRES_AT;
    if (expiry && !(Date.parse(expiry) > Date.now()))
      throw Error("Provider access expired");
    const bootstrap = path === "/key";
    const period = billingPeriod();
    const month = period.key;
    const reservedAt = await this.db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(7340022)`;
      if (this.blocked) throw Error("Provider unavailable");
      if (this.attempts >= this.maxAttempts)
        throw Error("Bounded verification request limit");
      if (Date.now() >= period.end)
        throw Error("Confirm provider billing period");
      const since = Date.now() - 60000;
      const [pressure] =
        await tx`select pg_database_size(current_database()) as bytes,current_setting('transaction_read_only') as ro,
          exists(select from rwabit.quota where period<>${month} and period_end>now()) as overlap,
          (${this.leaderPid ?? null}::int is null or exists(select from pg_locks where locktype='advisory' and classid=0 and objid=7340023 and objsubid=1 and granted and pid=${this.leaderPid ?? null}::int and database=(select oid from pg_database where datname=current_database()))) as owned,
          (select data from rwabit.control where id='backoff') backoff,
          (select count(*)::int from rwabit.control c cross join lateral jsonb_array_elements_text(c.data) t(ms)
            where c.id='request-window' and t.ms::bigint>${since}) recent,
          (select jsonb_build_object('start',data->'start','regularForecast',data->'regularForecast') from rwabit.control where id='tier-plan') plan,
          (select to_jsonb(q) from rwabit.quota q where period=${month} for update) quota`;
      if (!pressure.owned) {
        this.blocked = true;
        throw Error("Worker lease lost");
      }
      if (pressure.ro === "on") throw Error("Persistence unavailable");
      storageMode(Number(pressure.bytes));
      if (pressure.overlap) throw Error("Overlapping billing period");
      let q = pressure.quota;
      if (!q) {
        // Only a reserved /key request may open an automatic period.
        // An unchecked row authorizes zero market requests.
        if (!bootstrap) throw Error("Quota unavailable or reserved");
        const baseline = period.automatic
          ? "0"
          : process.env.COINGECKO_PERIOD_OPENING_USED;
        if (
          !baseline ||
          !/^\d+$/.test(baseline) ||
          !Number.isSafeInteger(+baseline) ||
          +baseline > 500000
        )
          throw Error("Confirm account usage baseline");
        await tx`insert into rwabit.quota(period,period_end,used,ceiling) select ${month},${new Date(period.end).toISOString()}::timestamptz,greatest(${+baseline}::int,coalesce(max(used),0)),500000 from rwabit.quota where period_end is null and checked>=${month}::timestamptz and checked<${new Date(period.end).toISOString()}::timestamptz on conflict do nothing`;
        [q] =
          await tx`select * from rwabit.quota where period=${month} for update`;
      }
      const circuit = pressure.backoff ? { data: pressure.backoff } : null;
      if (circuit && Number(circuit.data) > Date.now())
        throw Error("Provider cooling down");
      if (
        new Date(q.period_end).getTime() !== period.end ||
        !allowed(q.ceiling, q.used)
      )
        throw Error("Account credit ceiling reached");
      if (
        !bootstrap &&
        (!q.checked ||
          Date.now() - new Date(q.checked).getTime() > 3600000 ||
          !allowed(q.ceiling, q.used))
      )
        throw Error("Quota unavailable or reserved");
      if (
        bootstrap &&
        q.checked &&
        Date.now() - new Date(q.checked).getTime() < 30000
      )
        throw Error("Quota reconciliation cooling down");
      if (
        pressure.recent >=
        (q.checked
          ? workingRate(
              Number(q.rate),
              undefined,
              circuit
                ? Math.max(0.25, (Date.now() - Number(circuit.data)) / 300000)
                : 1,
            )
          : 1)
      )
        throw Error("Rate window full");
      const endpoint = endpointName(path);
      if (
        [
          "poolBatch",
          "poolCategory",
          "poolFilter",
          "tokenBatch",
          "poolDiscovery",
          "dexTokenTrades",
          "coinTickers",
          "chart",
        ].includes(endpoint)
      ) {
        const plan = { data: pressure.plan };
        if (
          plan?.data?.start === month &&
          periodCap(q.ceiling) - q.used <=
            Number(plan.data.regularForecast || 0)
        )
          throw Error("Service headroom exhausted");
      }
      if (this.smoke) {
        const limit = int("COINGECKO_SMOKE_MAX_ATTEMPTS", 40, 40);
        // Four account requests predate this database ledger, including the implementation quota probe.
        const prior = 4;
        await tx`insert into rwabit.control(id,data) values('initial-discovery',to_jsonb(${prior}::int)) on conflict do nothing`;
        const [sm] =
          await tx`update rwabit.control set data=to_jsonb((data::text)::int+1),at=now() where id='initial-discovery' and (data::text)::int<${limit} returning id`;
        if (!sm) throw Error("Initial discovery limit");
      }
      const reserved = Date.now();
      const regular =
        (endpoint === "rwaTickers" || endpoint === "exchangeBatch") &&
        /[?&]page=1(?:&|$)/.test(path);
      const [reservation] = await tx`with saved as (
        insert into rwabit.control(id,data) values
          ('request-window',jsonb_build_array(${reserved}::bigint)),
          (${"endpoints:" + month},jsonb_build_object(${endpoint}::text,1))
        on conflict(id) do update set data=case when excluded.id='request-window' then
          coalesce((select jsonb_agg(ms::bigint) from jsonb_array_elements_text(control.data) t(ms) where ms::bigint>${since}),'[]'::jsonb)||excluded.data
          else jsonb_set(control.data,array[${endpoint}]::text[],to_jsonb(coalesce((control.data->>${endpoint})::int,0)+1)) end,at=now()
      ) update rwabit.quota set service=service+${regular ? 0 : 1},used=used+1,attempts=attempts+1 where period=${month} returning attempts`;
      return { attempt: Number(reservation.attempts), regular };
    });
    if (Date.now() >= period.end)
      throw Error("Confirm provider billing period");
    this.attempts++;
    const local = this.local.getStore();
    if (local) local.attempts++;
    const sent = new Date().toISOString();
    const res = await fetch("https://pro-api.coingecko.com/api/v3" + path, {
      headers: { "x-cg-pro-api-key": process.env.COINGECKO_PRO_API_KEY },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!res.ok) {
      // Documented HTTP errors consume RPM but not a call credit. Keep the
      // reservation if another reconciliation has intervened or no response arrived.
      const bucket = reservedAt.regular ? "regular" : "service";
      await this.db.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(7340022)`;
        const released =
          await tx`update rwabit.quota set used=greatest(0,used-1) where period=${month} and (checked is null or checked<${sent}::timestamptz) returning period`;
        if (released.length)
          await tx`insert into rwabit.control(id,data) values(${"unbilled:" + month},jsonb_build_object(${bucket}::text,1)) on conflict(id) do update set data=jsonb_set(control.data,array[${bucket}]::text[],to_jsonb(coalesce((control.data->>${bucket})::int,0)+1)),at=now()`;
      });
      if ([401, 403].includes(res.status)) {
        this.blocked = true;
        await this
          .db`insert into rwabit.control(id,data) values('backoff',to_jsonb(${Date.now() + 3600000}::bigint)) on conflict(id) do update set data=excluded.data,at=now()`;
      }
      if (res.status === 429) {
        const retry = res.headers.get("retry-after");
        const delay = Math.max(
          60,
          (retry &&
            (Number(retry) || (Date.parse(retry) - Date.now()) / 1000)) ||
            60,
        );
        await this
          .db`insert into rwabit.control(id,data) values('backoff',${JSON.stringify(Date.now() + delay * 1000)}::text::jsonb) on conflict(id) do update set data=greatest(control.data,excluded.data),at=now()`;
      }
      throw Error("Provider HTTP " + res.status);
    }
    const body: unknown = await res.json();
    if (bootstrap) {
      const q = z
        .object({
          plan: z.string().optional(),
          monthly_call_credit: z.number().int().positive(),
          current_remaining_monthly_calls: z.number().int().nonnegative(),
          rate_limit_request_per_minute: z.number().int().positive(),
          api_key_rate_limit_request_per_minute: z
            .number()
            .int()
            .nonnegative()
            .optional(),
          current_total_monthly_calls: z
            .number()
            .int()
            .nonnegative()
            .optional(),
        })
        .parse(body);
      if (
        q.current_remaining_monthly_calls > q.monthly_call_credit ||
        (q.current_total_monthly_calls !== undefined &&
          q.current_total_monthly_calls + q.current_remaining_monthly_calls <
            q.monthly_call_credit)
      )
        throw Error("Untrusted provider quota");
      const multiLimit = /^(analyst|pro|enterprise)( plan)?$/i.test(
        q.plan?.trim() ?? "",
      )
        ? 50
        : 1;
      await this
        .db`insert into rwabit.control(id,data) values('pool-batch-entitlement',jsonb_build_object('limit',${multiLimit}::int,'period',${month}::text,'reportedRemaining',${q.current_remaining_monthly_calls}::bigint,'reportedLimit',${q.monthly_call_credit}::bigint)) on conflict(id) do update set data=excluded.data,at=now()`;
      await this
        .db`update rwabit.quota set ceiling=${Math.min(q.monthly_call_credit, int("COINGECKO_EXPECTED_MONTHLY_LIMIT", 500000, 100000000))},used=greatest(used,${Math.max(q.current_total_monthly_calls ?? 0, q.monthly_call_credit - q.current_remaining_monthly_calls)}+greatest(0,attempts-${reservedAt.attempt})),rate=${Math.min(q.rate_limit_request_per_minute, q.api_key_rate_limit_request_per_minute || q.rate_limit_request_per_minute)},checked=now() where period=${month}`;
    }
    return body;
  }
}
