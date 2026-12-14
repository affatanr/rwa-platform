import type { Sql } from "postgres";
function bounded(name: string, maximum: number) {
  const n = Number(process.env[name] || maximum);
  if (!Number.isInteger(n) || n < 1 || n > maximum)
    throw Error("Invalid database protection settings");
  return n;
}
export function storageLimits() {
  const warn = bounded("DB_SIZE_WARN_MB", 250) * 1e6,
    compact = bounded("DB_SIZE_CLEANUP_MB", 350) * 1e6,
    pause = bounded("DB_SIZE_HISTORY_PAUSE_MB", 400) * 1e6;
  if (warn >= compact || compact >= pause)
    throw Error("Invalid storage thresholds");
  return { warn, compact, pause };
}
export function storageMode(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0)
    throw Error("Unknown database size");
  const { warn, compact, pause } = storageLimits();
  return bytes >= pause
    ? "pause-history"
    : bytes >= compact
      ? "compact"
      : bytes >= warn
        ? "warn"
        : "normal";
}
async function batch(db: Sql, mode: ReturnType<typeof storageMode>) {
  return db.begin(async (tx) => {
    const [lock] = await tx`select pg_try_advisory_xact_lock(7340021) as ok`;
    if (!lock.ok) return { mode, busy: true };
    // Work on complete market-hours. Re-aggregation and removal commit together.
    const rolled = await tx`with buckets as (
 select market,date_trunc('hour',at) as h from rwabit.sample where at<date_trunc('hour',now()-${bounded("DB_HISTORY_RAW_HOURS", 48)}*interval '1 hour') group by 1,2 order by 2 limit 128
 ), summary as (
 select s.market,b.h,min(s.at) as first,max(s.at) as last,min(price) as low,max(price) as high,count(*) as n,
 (array_agg(price order by s.at))[1] as open,(array_agg(price order by s.at desc))[1] as close
 from buckets b join rwabit.sample s on s.market=b.market and s.at>=b.h and s.at<b.h+interval '1 hour' group by 1,2
 ), saved as (
 insert into rwabit.hourly(market,hour,first,last,low,high,count,open,close) select market,h,first,last,low,high,n,open,close from summary
 on conflict(market,hour) do update set first=least(hourly.first,excluded.first),last=greatest(hourly.last,excluded.last),low=least(hourly.low,excluded.low),high=greatest(hourly.high,excluded.high),count=hourly.count+excluded.count,open=case when excluded.first<hourly.first then excluded.open else hourly.open end,close=case when excluded.last>=hourly.last then excluded.close else hourly.close end returning market,hour
 ) delete from rwabit.sample s using saved b where s.market=b.market and s.at>=b.hour and s.at<b.hour+interval '1 hour'`;
    const hoursCleared =
      await tx`delete from rwabit.hourly where ctid in (select ctid from rwabit.hourly where hour<now()-${bounded("DB_HISTORY_ROLLUP_DAYS", 30)}*interval '1 day' limit 2048)`;
    const routesCleared =
      await tx`delete from rwabit.route where id in (select id from rwabit.route where closed<now()-${bounded("DB_CLOSED_ROUTE_DAYS", 30)}*interval '1 day' limit 1024)`;
    await tx`delete from rwabit.tier_activity where id in (select id from rwabit.tier_activity where at<now()-interval '30 days' order by at limit 1024)`;
    const controlsCleared =
      await tx`delete from rwabit.control where id in (select id from rwabit.control where (id like 'stock-5m:%' and at<now()-${bounded("DB_HISTORY_RAW_HOURS", 48)}*interval '1 hour')
 or (id like 'stock-1h:%' and at<now()-${bounded("DB_HISTORY_ROLLUP_DAYS", 30)}*interval '1 day')
 or (id like 'stock-ref:%' and at<now()-interval '7 days')
 or (id like 'stock-bars-5m:%' and substring(id from '^stock-bars-5m:([0-9]{1,8}):')::int<floor(extract(epoch from now()-interval '24 hours')/86400))
 or (id like 'stock-bars-1h:%' and substring(id from '^stock-bars-1h:([0-9]{1,8}):')::int<floor(extract(epoch from now()-interval '30 days')/86400))
 or (id like 'stock-history-progress:%' and at<now()-interval '7 days'
 and not exists(select 1 from rwabit.control ref where ref.id like 'stock-ref:%' and ref.data->>'instrument'=substring(control.id from 24)))
 or ((id like 'venue-stage:%' or id like 'cex-batch:%' or id like 'coin-fallback:%' or id like 'dex-trades:%') and at<now()-interval '10 minutes') or (id like 'dex-hint:%' and at<now()-interval '7 days') or (id like 'worker-minute:%' and at<now()-interval '7 days') order by at limit 2048)`;
    const scansCleared =
      await tx`delete from rwabit.scan where id in (select id from rwabit.scan where at<now()-${bounded("DB_SCAN_LOG_DAYS", 7)}*interval '1 day' limit 1024)`;
    await tx`delete from rwabit.quota where period < to_char(now() at time zone 'UTC'-interval '1 month','YYYY-MM')`;
    await tx`delete from rwabit.control where id like 'egress:%' and at<now()-interval '65 days'`;
    return {
      mode,
      rolledSamples: rolled.count,
      pending:
        rolled.count > 0 ||
        controlsCleared.count === 2048 ||
        hoursCleared.count === 2048 ||
        routesCleared.count === 1024 ||
        scansCleared.count === 1024,
    };
  });
}

export async function maintenance(db: Sql, apply = false) {
  const [size] = await db`select pg_database_size(current_database()) as bytes`;
  const mode = storageMode(Number(size.bytes));
  if (!apply) return { mode, dryRun: true };
  const deadline = Date.now() + 12000;
  let rolledSamples = 0;
  for (let n = 0; n < 32 && Date.now() < deadline; n++) {
    const r = await batch(db, mode);
    if ("busy" in r) return { mode, busy: true, pending: true, rolledSamples };
    rolledSamples += r.rolledSamples;
    if (!r.pending) return { mode, rolledSamples, pending: false };
  }
  return { mode, rolledSamples, pending: true };
}
export async function scheduledMaintenance(db: Sql, interval: number) {
  const [last] =
    await db`select data,at from rwabit.control where id='maintenance'`;
  if (
    last &&
    Date.now() - new Date(last.at).getTime() <
      (last.data?.pending
        ? 60000
        : Math.min(
            interval,
            bounded("DB_MAINTENANCE_INTERVAL_HOURS", 24) * 3600000,
          ))
  )
    return;
  const result = await maintenance(db, true);
  await db`insert into rwabit.control(id,data) values('maintenance',${JSON.stringify(result)}::text::jsonb) on conflict(id) do update set at=now(),data=excluded.data`;
}
