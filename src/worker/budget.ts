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
export class Provider {
  attempts = 0;
  blocked = false;
  constructor(
    private db: Sql,
    private smoke = false,
    private leaderPid?: number,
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
  async get(path: string) {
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
      await this.verifyLease(tx);
      const [pressure] =
        await tx`select pg_database_size(current_database()) as bytes,current_setting('transaction_read_only') as ro`;
      if (pressure.ro === "on") throw Error("Persistence unavailable");
      storageMode(Number(pressure.bytes));
      const [prior] =
        await tx`select period from rwabit.quota where period<> ${month} and period_end>now() limit 1`;
      if (prior) throw Error("Overlapping billing period");
      const baseline = process.env.COINGECKO_PERIOD_OPENING_USED;
      if (
        !baseline ||
        !/^\d+$/.test(baseline) ||
        !Number.isSafeInteger(+baseline) ||
        +baseline > 500000
      )
        throw Error("Confirm account usage baseline");
      await tx`insert into rwabit.quota(period,period_end,used,ceiling) select ${month},${new Date(period.end).toISOString()}::timestamptz,greatest(${+baseline}::int,coalesce(max(used),0)),500000 from rwabit.quota where period_end is null and checked>=${month}::timestamptz and checked<${new Date(period.end).toISOString()}::timestamptz on conflict do nothing`;
      const [q] =
        await tx`select * from rwabit.quota where period=${month} for update`;
      const [circuit] =
        await tx`select data from rwabit.control where id='backoff'`;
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
      const [window] =
        await tx`select data from rwabit.control where id='request-window'`;
      const windowData =
        typeof window?.data === "string"
          ? JSON.parse(window.data)
          : window?.data;
      const recent = ((windowData as number[]) || []).filter(
        (t) => Date.now() - t < 60000,
      );
      if (
        recent.length >=
        Math.min(
          int("COINGECKO_MAX_ATTEMPTS_PER_MINUTE", 60, 60),
          q.checked ? q.rate : 1,
        )
      )
        throw Error("Rate window full");
      if (this.smoke) {
        const limit = int("COINGECKO_SMOKE_MAX_ATTEMPTS", 40, 40);
        // Four account requests predate this database ledger, including the implementation quota probe.
        const prior = 4;
        await tx`insert into rwabit.control(id,data) values('initial-discovery',to_jsonb(${prior}::int)) on conflict do nothing`;
        const [sm] =
          await tx`update rwabit.control set data=to_jsonb((data::text)::int+1),at=now() where id='initial-discovery' and (data::text)::int<${limit} returning id`;
        if (!sm) throw Error("Initial discovery limit");
      }
      recent.push(Date.now());
      await tx`insert into rwabit.control(id,data) values('request-window',${JSON.stringify(recent)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
      const regular =
        /\/tickers\?/.test(path) && /[?&]page=1(?:&|$)/.test(path);
      const [reservation] =
        await tx`update rwabit.quota set service=service+${regular ? 0 : 1},used=used+1,attempts=attempts+1 where period=${month} returning attempts`;
      return Number(reservation.attempts);
    });
    this.attempts++;
    const res = await fetch("https://pro-api.coingecko.com/api/v3" + path, {
      headers: { "x-cg-pro-api-key": process.env.COINGECKO_PRO_API_KEY },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!res.ok) {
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
          .db`insert into rwabit.control(id,data) values('backoff',${JSON.stringify(Date.now() + delay * 1000)}::text::jsonb) on conflict(id) do update set data=excluded.data`;
      }
      throw Error("Provider HTTP " + res.status);
    }
    const body: unknown = await res.json();
    if (bootstrap) {
      const q = z
        .object({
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
      if (q.current_remaining_monthly_calls > q.monthly_call_credit)
        throw Error("Untrusted provider quota");
      await this
        .db`update rwabit.quota set ceiling=${Math.min(q.monthly_call_credit, int("COINGECKO_EXPECTED_MONTHLY_LIMIT", 500000, 100000000))},used=greatest(used,${Math.max(q.current_total_monthly_calls ?? 0, q.monthly_call_credit - q.current_remaining_monthly_calls)}+greatest(0,attempts-${reservedAt})),rate=${Math.min(q.rate_limit_request_per_minute, q.api_key_rate_limit_request_per_minute || q.rate_limit_request_per_minute)},checked=now() where period=${month}`;
    }
    return body;
  }
}
