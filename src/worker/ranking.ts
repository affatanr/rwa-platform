import { egressMode } from "../db/egress";
import type { Sql } from "postgres";
import type { Pair, Leg } from "../lib/model";
import { currentDexLeg, currentRoute } from "../db/route-policy";
import { inspected } from "./queue";
import { storageMode } from "../db/maintenance";

import {
  billingPeriod,
  forecast,
  fitCapacity,
  priorityMinimum,
  tiers,
} from "./schedule";
export function observation(
  legs: Leg[],
  routes: Pair[],
  now: number,
  pages: number,
) {
  const min = priorityMinimum();
  const good = routes
    .filter(
      (r) =>
        !min ||
        [r.low.volume, r.high.volume].every(
          (v) => v !== null && Number(v) >= min,
        ),
    )
    .sort((a, b) => Number(b.spread) - Number(a.spread));
  const best = good[0];
  return {
    markets: legs.filter((l) => !l.flag && Number(l.nativePrice) > 0).length,
    routes: routes.length,
    spread: best ? Number(best.spread) : null,
    validUntil: best
      ? Math.min(
          ...[best.low, best.high].map((l) =>
            Math.min(
              Date.parse(l.at) + 900000,
              Date.parse(l.observed) + Math.max(300000, l.interval * 2000),
            ),
          ),
        )
      : 0,
    pages,
  };
}
export async function rebalance(db: Sql, force = false) {
  const now = Date.now(),
    period = billingPeriod(now);
  if (!force) {
    const [cached] =
      await db`select data from rwabit.control where id='tier-plan' and at>now()-interval '15 seconds'`;
    if (
      cached?.data?.version === 5 &&
      cached.data.traffic === egressMode() &&
      cached.data.start === period.key
    )
      return cached.data as ReturnType<typeof forecast>;
  }
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(7340024)`;
    const minVolume = priorityMinimum();
    const current = await tx`select r.id,r.asset from rwabit.eligible_route r
      where ${currentRoute(tx as unknown as Sql)} and r.spread>=0.25 and data->'low'->>'venue'<>'ondo_global_markets' and data->'high'->>'venue'<>'ondo_global_markets'
      and (${minVolume}::numeric=0 or ((data->'low'->>'volume')::numeric>=${minVolume} and (data->'high'->>'volume')::numeric>=${minVolume}))
      order by floor(r.spread*20) desc,case (select data->>r.id from rwabit.control where id='route-priorities') when 'HOT' then 0 when 'WARM' then 1 else 2 end,r.spread desc,r.id limit 20`;
    // Temporarily reserve an incumbent's seat when the worker has unfinished
    // work. The reservation expires one effective interval after freshness,
    // bounded to fifteen minutes, and never admits a stale public comparison.
    const held = await tx`select r.id,r.asset,prior.value priority
      from rwabit.eligible_route r join rwabit.eligible_asset a on a.id=r.asset
      join rwabit.control c on c.id='route-priorities'
      cross join lateral jsonb_each_text(c.data) prior
      where prior.key=r.id and prior.value in ('HOT','WARM') and r.closed is null and r.mode='exchange' and r.spread>=0.25
      and r.data->'low'->>'quoteId' in ('usd-coin','tether')
      and r.data->'low'->>'quoteId'=r.data->'high'->>'quoteId'
      and r.data->'low'->>'mint'=r.data->'high'->>'mint'
      and r.data->'low'->>'coin'=r.data->'high'->>'coin'
      and r.data->'low'->>'issuer'=r.data->'high'->>'issuer'
      and r.data->'low'->>'venue'<>'ondo_global_markets' and r.data->'high'->>'venue'<>'ondo_global_markets'
      and (${minVolume}::numeric=0 or ((r.data->'low'->>'volume')::numeric>=${minVolume} and (r.data->'high'->>'volume')::numeric>=${minVolume}))
      and not exists(select 1 from rwabit.eligible_route where id=r.id and ${currentRoute(tx as unknown as Sql)})
      and ${currentDexLeg(tx as unknown as Sql, tx`(r.data->'low')`)}
      and ${currentDexLeg(tx as unknown as Sql, tx`(r.data->'high')`)}
      and (a.partial or a.schedule?'retry' or a.schedule?'claimedDue' or a.due<now())
      and least((r.data->'low'->>'at')::timestamptz+interval '15 minutes',
        (r.data->'high'->>'at')::timestamptz+interval '15 minutes',
        (r.data->'low'->>'observed')::timestamptz+greatest(300,2*(r.data->'low'->>'interval')::int)*interval '1 second',
        (r.data->'high'->>'observed')::timestamptz+greatest(300,2*(r.data->'high'->>'interval')::int)*interval '1 second')
        +least(900,greatest(60,coalesce((a.schedule->>'interval')::int,120)))*interval '1 second'>now()
      order by r.id`;
    const ranked: (typeof current)[number][] = [];
    const routeTiers: Record<string, string> = {};
    for (const [priority, capacity] of [
      ["HOT", 5],
      ["WARM", 15],
    ] as const) {
      const reservations = held
        .filter((r) => r.priority === priority)
        .slice(0, capacity);
      const selected = [
        ...reservations,
        ...current
          .filter(
            (r) =>
              !Object.hasOwn(routeTiers, r.id) &&
              !held.some((h) => h.id === r.id),
          )
          .slice(0, capacity - reservations.length),
      ];
      for (const route of selected) {
        routeTiers[route.id] = priority;
        ranked.push(route);
      }
    }
    const required = new Map<string, number>();
    ranked.forEach((r) => {
      if (!required.has(r.asset))
        required.set(r.asset, routeTiers[r.id] === "HOT" ? 0 : 1);
    });
    await tx`insert into rwabit.control(id,data) values('route-priorities',${JSON.stringify(routeTiers)}::text::jsonb) on conflict(id) do update set at=now(),data=excluded.data where control.data is distinct from excluded.data`;
    // Count unchanged assignments in SQL, including comparable and priority
    // stocks. Never transfer tickers, alias maps or batch evidence to rank.
    const targets = JSON.stringify(Object.fromEntries(required));
    const settled = tx`(coalesce((schedule->>'assigned')::boolean,false)
      and tier=coalesce((${targets}::text::jsonb->>id)::int,
        case when (schedule->>'routes')::int>0 or (schedule->>'awaitingFreshPair')::boolean then 2
             when (schedule->>'markets')::int>0 then 3 else 4 end))`;
    const groups =
      await tx`select tier,count(*)::int as n from rwabit.eligible_asset where schedule?'markets' and ${settled} group by tier`;
    const rows = await tx`select id,name,symbol,tier,jsonb_build_object(
        'assigned',schedule->'assigned','routes',schedule->'routes','awaitingFreshPair',schedule->'awaitingFreshPair',
        'markets',schedule->'markets','spread',schedule->'spread',
        'priorMarkets',schedule->'priorMarkets','priorSpread',schedule->'priorSpread') schedule
        from rwabit.eligible_asset where schedule?'markets' and not ${settled} order by id`;
    const membership = new Map(
        rows.map((r) => [
          r.id,
          required.get(r.id) ??
            (r.schedule.routes || r.schedule.awaitingFreshPair
              ? 2
              : r.schedule.markets
                ? 3
                : 4),
        ]),
      ),
      counts = [0, 0, 0, 0, 0],
      costs = [1, 1, 1, 1, 1];
    // Use observed pages rather than one assumed request for a paginated refresh.
    const samples =
      await tx`select a.tier,avg(s.pages) as mean from (select asset,pages from rwabit.scan where pages>0 or outcome='shared CEX' order by id desc limit 2000) s join rwabit.asset a on a.id=s.asset group by a.tier`;
    for (const r of samples) costs[r.tier] = Math.max(0, Number(r.mean));
    for (const t of membership.values()) counts[t]++;
    for (const group of groups) counts[group.tier] += group.n;
    const [q] =
      await tx`select used,ceiling,service-coalesce((select (c.data->>'service')::int from rwabit.control c where c.id=concat('unbilled:',q.period)),0) service from rwabit.quota q where period=${period.key}`;
    if (!q) throw Error("Missing period quota");
    const [health] =
      await tx`select data from rwabit.control where id='storage-policy'`;
    const budgetPlan = forecast(
      counts,
      costs,
      q.used,
      q.ceiling,
      period.start,
      period.end,
      now,
      q.service,
      Boolean(
        health?.data?.paused ||
        (health?.data?.bytes !== undefined &&
          storageMode(Number(health.data.bytes)) === "compact"),
      ),
      egressMode(),
    );
    // The UTC minute is fixed when the event is queued. A busy SQL socket can
    // finish the write in the following minute, changing control.at.
    const [sample] =
      await tx`select count(*)::int minutes,sum((data->>'successful')::int)::int successes,
      sum(coalesce((data->>'busyMs')::numeric,0)) processing_ms,
      sum(coalesce((data->>'egressWaitMs')::numeric,0)) paced_ms,
      sum(coalesce((data->>'dexMs')::numeric,0)) dex_ms
      from rwabit.control where id like 'worker-minute:%'
      and at>=date_trunc('minute',now())-interval '10 minutes'
      and (right(id,16)||':00Z')::timestamptz>=date_trunc('minute',now())-interval '10 minutes'
      and (right(id,16)||':00Z')::timestamptz<date_trunc('minute',now())
      and ((data->>'busyMs')::numeric>0 or (data->>'egressWaitMs')::numeric>0) and (right(id,16)||':00Z')::timestamptz>(select (data->>'startedAt')::timestamptz from rwabit.control where id='worker-runtime')`;
    let plan = budgetPlan;
    if (
      sample.minutes >= 3 &&
      sample.successes >= 20 &&
      Number(sample.processing_ms) > 0
    ) {
      const [queue] =
        await tx`select exists(select 1 from rwabit.asset where data?'listing' and not ${inspected(tx as unknown as Sql)}) discovering`;
      plan = fitCapacity(
        budgetPlan,
        // Busy wall time already includes concurrent DEX work and SQL contention.
        (sample.successes * 60000 * 0.9) /
          (Number(sample.processing_ms) + Number(sample.paced_ms)),
        queue.discovering,
      );
    }
    for (const group of groups) {
      const seconds = plan.intervals[group.tier];
      await tx`update rwabit.asset a set schedule=a.schedule||jsonb_build_object('interval',${seconds}::bigint)
        ||case when a.tier<=2 then jsonb_build_object('priorSpread',a.schedule->'spread','priorMarkets',coalesce(a.schedule->'markets','0')) else '{}'::jsonb end,due=least(a.due,now()+${seconds}::bigint*interval '1 second') where a.id in (select id from rwabit.eligible_asset where ${settled} and tier=${group.tier} and (schedule->>'interval')::bigint is distinct from ${seconds}::bigint)`;
    }
    const changes = [];
    const activities = [];
    for (const r of rows) {
      const t = membership.get(r.id)!,
        s = r.schedule || {},
        was = s.assigned ? r.tier : null;
      if (was === t && s.interval === plan.intervals[t]) continue;
      const reason =
        was === null
          ? "First verified observation"
          : t <= 1
            ? "Comparable gross spread rank"
            : t === 2
              ? "Comparable markets outside priority ranks"
              : t === 3
                ? "Priced markets without a ranked comparison"
                : "No eligible priced market";
      const state = {
        assigned: true,
        interval: plan.intervals[t],
        priorSpread: s.spread ?? null,
        priorMarkets: s.markets ?? 0,
      };
      changes.push({
        id: r.id,
        t,
        i: plan.intervals[t],
        s: state,
      });
      if (was !== t)
        activities.push({
          asset: r.id,
          data: {
            name: r.name,
            symbol: r.symbol,
            from: was === null ? null : tiers[was],
            to: tiers[t],
            reason,
            previousSpread: s.priorSpread ?? null,
            spread: s.spread ?? null,
            previousMarkets: s.priorMarkets ?? 0,
            markets: s.markets ?? 0,
          },
        });
    }
    if (activities.length)
      await tx`insert into rwabit.tier_activity(asset,data) select d->>'asset',d->'data' from jsonb_array_elements(${JSON.stringify(activities)}::text::jsonb) d`;
    if (changes.length)
      await tx`update rwabit.asset a set tier=c.t,schedule=a.schedule||c.s,due=least(a.due,now()+c.i*interval '1 second') from jsonb_to_recordset(${JSON.stringify(changes)}::text::jsonb) c(id text,t int,i int,s jsonb) where a.id=c.id`;
    await tx`insert into rwabit.control(id,data) values('tier-plan',${JSON.stringify({ capacityOverload: false, ...plan, version: 5, reservedRouteSeats: held.length, capacityEvidence: { minutes: sample.minutes, successes: sample.successes, scanProcessingMs: Number(sample.processing_ms), egressWaitMs: Number(sample.paced_ms), dexProcessingMs: Number(sample.dex_ms) }, start: new Date(period.start), end: new Date(period.end) })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    return plan;
  });
}
