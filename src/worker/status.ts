import type { Sql } from "postgres";
import { coverageCounters } from "./normalize";
import { discovery } from "./queue";
import { workingRate } from "./budget";
import { currentRoute, currentDexLeg } from "../db/route-policy";
import { targets, tiers } from "./schedule";

type Bucket = { at: Date; data: Record<string, number> };
const round = (n: number) => Math.round(n * 100) / 100;
const total = (b: Bucket[], key: string) =>
  b.reduce((n, r) => n + (r.data[key] ?? 0), 0);
function measurements(b: Bucket[]) {
  const jobs = total(b, "jobs");
  return {
    jobs,
    firstStarts: total(b, "firstJobs"),
    recurringStarts: total(b, "recurringJobs"),
    firstCompleted: total(b, "firstCompleted"),
    successful: total(b, "successful"),
    recurringCompleted: total(b, "recurringCompleted"),
    delaysByLane: Object.fromEntries(
      ["priority", "discovery", "background"].map((lane) => {
        const n = total(b, lane + "Starts");
        return [
          lane,
          {
            starts: n,
            averageSeconds: n
              ? round(total(b, lane + "DelayMs") / n / 1000)
              : null,
            maximumSeconds: n
              ? round(
                  Math.max(...b.map((r) => r.data[lane + "MaxDelayMs"] ?? 0)) /
                    1000,
                )
              : null,
          },
        ];
      }),
    ),
    averageJobSeconds: jobs
      ? round(total(b, "durationMs") / jobs / 1000)
      : null,
    averageStartDelaySeconds: jobs
      ? round(total(b, "delayMs") / jobs / 1000)
      : null,
    maximumStartDelaySeconds: jobs
      ? round(Math.max(...b.map((r) => r.data.maxDelayMs || 0)) / 1000)
      : null,
  };
}
export async function workerStatus(db: Sql) {
  const now = Date.now(),
    range = 15;
  const state = await discovery(db);
  const control =
    await db`select id,at,data from rwabit.control where id in ('tier-plan','initial-market-discovery-completed','backoff','request-window','storage-policy','maintenance','dex-last-batch','cex-last-batch','listing-refresh','route-priorities','dex-backfill-completed')`;
  const entry = (id: string) => control.find((r) => r.id === id);
  const plan = entry("tier-plan")?.data;
  const queue =
    await db`select case when verified and schedule->>'assigned'='true' then tier else -1 end tier,
 count(*)::int assets,count(*) filter(where due<=now())::int due,
 count(*) filter(where due+coalesce((schedule->>'interval')::bigint,120)*interval '1 second'<now())::int overdue_by_full_interval,
 min(due) earliest_due,round(avg(extract(epoch from now()-due)) filter(where due<=now()))::bigint average_lateness_seconds,
 round(max(extract(epoch from now()-due)) filter(where due<=now()))::bigint maximum_lateness_seconds
 from rwabit.asset where (data->'listing'->>'expires')::timestamptz>now() group by 1 order by 1`;
  const weekly = await db<
    Bucket[]
  >`select max(last_at) at,jsonb_object_agg(k,value) data from (
    select k,max(c.at) last_at,case when lower(k) like '%maxdelayms' then max(v::bigint) else sum(v::bigint) end value
    from rwabit.control c cross join lateral jsonb_each_text(c.data) m(k,v)
    where c.id like 'worker-minute:%' and c.at>now()-interval '7 days' group by k
  ) metrics having count(*)>0`;
  const recent = await db<
    Bucket[]
  >`select at,data from rwabit.control where id like 'worker-minute:%' and at>now()-interval '15 minutes' order by at`;
  const [scans] =
    await db`select max(at) latest,count(*)::int records,count(*) filter(where partial)::int incomplete,
 count(*) filter(where not partial and at>=now()-interval '15 minutes')::int recent_success,
 count(*) filter(where pages>0)::int paginated_measurements,round(avg(pages) filter(where pages>0),3) mean_ticker_pages,
 max(pages) max_ticker_pages,coalesce(sum(greatest(pages-1,0)),0)::int extra_ticker_pages from rwabit.scan where at>now()-interval '7 days'`;
  const [active] =
    await db`select count(*)::int successes,min(at) first,max(at) last from rwabit.scan where not partial and at>(select max(at) from rwabit.scan)-interval '15 minutes'`;
  const [q] =
    await db`select period,rate,used,ceiling,attempts,service,attempts-service regular_attempts,used-attempts reconciled_or_opening,checked from rwabit.quota order by period desc limit 1`;
  const [leader] =
    await db`select exists(select 1 from pg_locks where locktype='advisory' and classid=0 and objid=7340023 and objsubid=1 and granted and database=(select oid from pg_database where datname=current_database())) active`;
  const activity =
    await db`select asset,at,data from rwabit.tier_activity order by id desc limit 25`;
  const accounting =
    await db`select id,data,at from rwabit.control where id='initial-discovery' or id=concat('egress:',to_char(now(),'YYYY-MM'))`;
  const relations =
    await db`select relname as relation,pg_total_relation_size(oid)::bigint as bytes from pg_class where relnamespace='rwabit'::regnamespace and relkind='r' order by bytes desc limit 16`;
  const recentMetrics = measurements(recent),
    latest = recent.at(-1);
  const observedMinutes = recent.length
    ? Math.min(range, (now - +new Date(recent[0].at)) / 60000)
    : 0;
  const firstRate = recentMetrics.firstCompleted / range;
  const demand = queue.reduce(
    (n, r) =>
      r.tier >= 0 && plan?.intervals?.[r.tier] > 0
        ? n + (r.assets * 60) / plan.intervals[r.tier]
        : n,
    0,
  );
  const window = entry("request-window")?.data ?? [];
  const completeAt = entry("initial-market-discovery-completed")?.at || null;
  const mature =
    observedMinutes >= 10 &&
    recentMetrics.firstCompleted >= 10 &&
    latest &&
    +new Date(latest.at) > now - 120000;
  const successRate = round(scans.recent_success / range);
  const [backfill] =
    await db`with m as (select a.id,t,count(*) over(partition by upper(t->>'mint')) owners from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t)
  select count(*)::int mappings,count(*) filter(where owners>1)::int ambiguous,count(*) filter(where owners=1 and c.data->>'complete'='true')::int completed,
  count(*) filter(where owners=1 and coalesce(c.data->>'complete','false')<>'true')::int pending,count(*) filter(where c.data->>'reason'='pool discovery deferred')::int retry
  from m left join rwabit.control c on c.id=concat('dex-job:',m.id,':',t->>'id',':',t->>'issuer',':',t->>'mint')`;
  const [pools] =
    await db`select count(*)::int verified_pools from rwabit.control where id like 'dex-pool:%' and (data->>'verified')::bigint>extract(epoch from now()-interval '7 days')*1000`;
  const aliases =
    await db`select v->>'reason' reason,count(*)::int cached_decisions from rwabit.eligible_asset a cross join lateral jsonb_each(a.schedule->'aliases'->'decisions') m(k,v) where (v->>'expires')::bigint>extract(epoch from now())*1000 group by 1`;
  const markets =
    await db`select data->>'kind' kind,count(*)::int unique_markets,count(distinct venue)::int unique_venues from rwabit.eligible_market where venue<>'ondo_global_markets' and data->>'quoteId' in ('usd-coin','tether') and ${currentDexLeg(db, db`data`)} group by 1`;
  const routes =
    await db`select data->'low'->>'kind' lower_kind,data->'high'->>'kind' higher_kind,coalesce((select c.data->>r.id from rwabit.control c where id='route-priorities'),'COLD') priority,count(*)::int current_routes,count(distinct asset)::int unique_assets from rwabit.eligible_route r where ${currentRoute(db)} and data->'low'->>'venue'<>'ondo_global_markets' and data->'high'->>'venue'<>'ondo_global_markets' group by 1,2,3`;
  const [endpoints] = q
    ? await db`select data from rwabit.control where id=${"endpoints:" + q.period}`
    : [];
  const [unbilled] = q
    ? await db`select data from rwabit.control where id=${"unbilled:" + q.period}`
    : [];
  const [batchUse] =
    await db`select count(*)::int shared_scans,coalesce(sum(pages),0)::int charged_batch_pages from rwabit.scan where outcome='shared CEX' and at>now()-interval '7 days'`;
  return {
    asOf: new Date(now),
    mode: state.pending
      ? "Bootstrap"
      : backfill.pending
        ? "DEX Backfill"
        : "Steady-state",
    dexBackfill: {
      ...backfill,
      ...pools,
      firstCompletedAt: entry("dex-backfill-completed")?.at ?? null,
      aliases,
      lastPoolBatch: entry("dex-last-batch")?.data ?? null,
    },
    coverage: { markets, routes },
    listingDirectory: entry("listing-refresh")?.data ?? null,
    sources: {
      periodAttempts: endpoints?.data ?? {},
      lastExchangeBatch: entry("cex-last-batch")?.data ?? null,
      ...batchUse,
    },
    rate: {
      confirmed: q?.rate ?? null,
      working: q?.rate
        ? Number(entry("backoff")?.data) > now
          ? 0
          : workingRate(
              q.rate,
              undefined,
              entry("backoff")
                ? Math.max(
                    0.25,
                    (now - Number(entry("backoff")!.data)) / 300000,
                  )
                : 1,
            )
        : null,
    },
    workerLeaseHeld: leader.active,
    ingestionFlag: process.env.INGEST_ENABLED === "true",
    initialDiscovery: {
      ...state,
      firstPassCompletedAt: completeAt,
      estimatedCompletion:
        state.pending && mature
          ? new Date(now + (state.pending / firstRate) * 60000)
          : null,
      estimateBasis: state.pending
        ? mature
          ? "First completions in last 15 minutes"
          : "Insufficient recent first-inspection measurements"
        : "Queue complete",
    },
    queue: {
      backlog: queue.reduce((a, r) => a + r.due, 0),
      tiers: [-1, 0, 1, 2, 3, 4].map((t) => ({
        name: tiers[t] ?? "Unassigned / no eligible product",
        assets: 0,
        due: 0,
        overdue_by_full_interval: 0,
        ...queue.find((r) => r.tier === t),
        targetIntervalSeconds: targets[t] || null,
        effectiveIntervalSeconds: plan?.intervals?.[t] ?? null,
      })),
    },
    throughput: {
      windowMinutes: range,
      successfulScansPerMinute: successRate,
      apiAttemptsLastMinute: (Array.isArray(window)
        ? window
        : JSON.parse(window)
      ).filter((t: number) => t <= now && t > now - 60000).length,
      actualJobs: recentMetrics,
      sevenDayJobs: measurements(weekly),
      scheduledRecurringScansPerMinute: round(demand),
      lastActive15MinuteWindow: {
        ...active,
        successfulScansPerMinute: round(active.successes / range),
      },
      recentRecurringCompletionsPerMinute: round(
        recentMetrics.recurringCompleted / range,
      ),
      sufficientForRecurringDemand:
        recentMetrics.jobs >= 10 && observedMinutes >= 10
          ? recentMetrics.recurringCompleted / range >= demand
          : null,
    },
    sourceCoverageLastSevenDays: Object.fromEntries(
      Object.keys(coverageCounters()).map((k) => [
        k,
        weekly[0]?.data[k] ?? null,
      ]),
    ),
    pagination: scans,
    credits: q
      ? {
          ...q,
          serviceAccounted: q.service - (unbilled?.data.service ?? 0),
          regularAccounted: q.regular_attempts - (unbilled?.data.regular ?? 0),
          confirmedUnbilled: unbilled?.data ?? {},
        }
      : null,
    scheduleVersion: plan?.version ?? (plan ? 1 : null),
    plan,
    activity,
    accounting,
    relations,
    storage: entry("storage-policy")?.data,
    coolingUntil: entry("backoff")?.data ?? null,
  };
}
