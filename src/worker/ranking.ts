import type { Sql } from "postgres";
import type { Pair, Leg } from "../lib/model";
import { inspected } from "./queue";
import { storageMode } from "../db/maintenance";

import {
  assign,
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
      await db`select data from rwabit.control where id='tier-plan' and at>now()-interval '1 minute'`;
    if (cached?.data?.start === period.key)
      return cached.data as ReturnType<typeof forecast>;
  }
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(7340024)`;
    // Stocks with unchanged non-comparable coverage need counts and due times only.
    // Keep their potentially large population inside PostgreSQL.
    const settled = tx`(coalesce((schedule->>'assigned')::boolean,false) and coalesce((schedule->>'routes')::int,0)=0 and not coalesce((schedule->>'awaitingFreshPair')::boolean,false) and tier=case when (schedule->>'markets')::int>0 then 3 else 4 end)`;
    const groups =
      await tx`select tier,count(*)::int as n from rwabit.eligible_asset where schedule?'markets' and ${settled} group by tier`;
    const rows =
      await tx`select id,name,symbol,tier,schedule from rwabit.eligible_asset where schedule?'markets' and not ${settled} order by id`;
    const candidates = rows.map((r) => ({
      id: r.id as string,
      tier: r.schedule?.assigned ? r.tier : 4,
      markets: r.schedule?.markets ?? 0,
      routes:
        r.schedule?.routes || Number(Boolean(r.schedule?.awaitingFreshPair)),
      spread: r.schedule?.spread ?? null,
      validUntil: r.schedule?.validUntil ?? 0,
      awaitingRefresh:
        !!r.schedule?.assigned &&
        r.tier <= 1 &&
        r.schedule.routes > 0 &&
        (Boolean(r.schedule.retry) ||
          (r.schedule.spread > 0 && r.schedule.validUntil < now)),
    }));
    const membership = assign(candidates, now),
      counts = [0, 0, 0, 0, 0],
      costs = [1, 1, 1, 1, 1];
    // Use observed pages rather than one assumed request for a paginated refresh.
    const samples =
      await tx`select a.tier,avg(s.pages) as mean from (select asset,pages from rwabit.scan where pages>0 order by id desc limit 2000) s join rwabit.asset a on a.id=s.asset group by a.tier`;
    for (const r of samples) costs[r.tier] = Math.max(1, Number(r.mean));
    for (const t of membership.values()) counts[t]++;
    for (const group of groups) counts[group.tier] += group.n;
    const [q] =
      await tx`select used,ceiling,service from rwabit.quota where period=${period.key}`;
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
    );
    const [sample] =
      await tx`select count(*)::int minutes,sum((data->>'successful')::int)::int successes from rwabit.control where id like 'worker-minute:%'
     and at>=date_trunc('minute',now())-interval '10 minutes' and at<date_trunc('minute',now())
     and (data->>'maxDelayMs')::bigint>=60000`;
    let plan = budgetPlan;
    if (sample.minutes >= 8 && sample.successes >= 20) {
      const [queue] =
        await tx`select exists(select 1 from rwabit.asset where data?'listing' and not ${inspected(tx as unknown as Sql)}) discovering`;
      plan = fitCapacity(budgetPlan, sample.successes / 10, queue.discovering);
    }
    for (const group of groups) {
      const seconds = plan.intervals[group.tier];
      await tx`update rwabit.asset a set schedule=jsonb_set(a.schedule,'{interval}',to_jsonb(${seconds}::bigint)),due=case when a.due<=now() or a.schedule?'retry' then a.due else coalesce(a.scanned+least(${seconds}::bigint,${Math.ceil((period.end - now) / 1000)}::int)*interval '1 second',a.due) end where a.id in (select id from rwabit.eligible_asset where ${settled} and tier=${group.tier} and (schedule->>'interval')::bigint is distinct from ${seconds}::bigint)`;
    }
    const changes = [];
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
        ...s,
        assigned: true,
        interval: plan.intervals[t],
        priorSpread: s.spread ?? null,
        priorMarkets: s.markets ?? 0,
      };
      changes.push({
        id: r.id,
        t,
        i: Math.min(Math.ceil((period.end - now) / 1000), plan.intervals[t]),
        s: state,
      });
      if (was !== t)
        await tx`insert into rwabit.tier_activity(asset,data) values(${r.id},${JSON.stringify({ name: r.name, symbol: r.symbol, from: was === null ? null : tiers[was], to: tiers[t], reason, previousSpread: s.priorSpread ?? null, spread: s.spread ?? null, previousMarkets: s.priorMarkets ?? 0, markets: s.markets ?? 0 })}::text::jsonb)`;
    }
    if (changes.length)
      await tx`update rwabit.asset a set tier=c.t,schedule=c.s,due=case when a.due<=now() or a.schedule?'retry' then least(a.due,coalesce(a.scanned+c.i*interval '1 second',a.due)) else coalesce(a.scanned+c.i*interval '1 second',a.due) end from jsonb_to_recordset(${JSON.stringify(changes)}::text::jsonb) c(id text,t int,i int,s jsonb) where a.id=c.id`;
    await tx`insert into rwabit.control(id,data) values('tier-plan',${JSON.stringify({ ...plan, start: new Date(period.start), end: new Date(period.end) })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    return plan;
  });
}
