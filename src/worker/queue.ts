import type { Sql } from "postgres";

export const inspected = (db: Sql) =>
  db`(coalesce(schedule?'firstInspected',false) or coalesce(schedule?'markets',false) or (mapped is not null and tokens='[]'))`;
// Only call after acquiring the single-worker session lock.
export async function restoreClaims(db: Sql) {
  const restored =
    await db`update rwabit.asset set due=least(due,(schedule->>'claimedDue')::timestamptz),schedule=schedule-'claimedDue' where schedule?'claimedDue' returning id`;
  return restored.length;
}
// Recovery changes claim order only. It never makes a stale route public,
// changes a due date or repeats completed discovery. One bounded cohort per boot.
export async function recoveryAssets(db: Sql) {
  const rows = await db`with markets as (
    select asset,count(distinct data->>'family') venues,
      max(coalesce((data->>'volume')::numeric,0)) volume
    from rwabit.eligible_market where venue<>'ondo_global_markets' and data->>'flag'='false'
    group by asset
  ), previous as (select asset,max(seen) seen from rwabit.eligible_route
    where mode='exchange' and seen>now()-interval '30 days' group by asset)
  select a.id from rwabit.eligible_asset a left join markets m on m.asset=a.id left join previous r on r.asset=a.id
  where a.due<=now() and (r.seen is not null or m.venues>=2 or a.tier<=2)
    and (a.scanned is null or a.scanned<now()-interval '5 minutes')
  order by a.tier<=1 desc,r.seen is not null desc,m.venues desc nulls last,m.volume desc nulls last,a.due,a.id limit 50`;
  return rows.map((r) => String(r.id));
}

// Immutable claim metadata is keyed by the DB digest, never just the stock ID.
// Capture the offered entries before awaiting SQL so another lane's eviction
// cannot invalidate this claim. Bounded to 96 x 32 KiB per worker.
type Metadata = {
  data: unknown;
  tokens: unknown;
  aliases: unknown;
  batchCoverage: unknown;
};
const claimMetadata = new WeakMap<Sql, Map<string, Metadata>>();
export async function claimDue(db: Sql, recovery: string[] = []) {
  let remembered = claimMetadata.get(db);
  if (!remembered) claimMetadata.set(db, (remembered = new Map()));
  const offered = new Map(remembered);
  // A single statement locks and claims one job. Service debt guarantees
  // discovery and slow tiers a turn even with permanently overdue priority.
  // When three other claims are still outstanding, protect the last slot
  // for an imminent priority deadline. Service debt still takes precedence.
  const [result] = await db`with candidates as (
      select id,due,array_position(${db.array(recovery)}::text[],id) recovery,
      case when coalesce(schedule->>'retry','')='venue' then 'priority'
      when not ${inspected(db)} then 'discovery'
      when tier in (0,1) then 'priority' when tier=2 and verified then 'recurring' else 'background' end lane
      from rwabit.asset where due<=now() and not coalesce(schedule?'claimedDue',false)
      and (data->'listing'->>'expires')::timestamptz>now()
    ), service as (select (select data from rwabit.control where id='queue-service') served),
    chosen as (
      select a.id,c.due scheduled,c.lane,c.recovery from candidates c join rwabit.asset a on a.id=c.id
      cross join service
      cross join lateral (select coalesce((served->>c.lane)::bigint,0) last_served) s
      where c.lane='priority' or last_served<${Date.now() - 60000}
       or not exists(select 1 from rwabit.eligible_asset p where p.tier<=1 and p.due>now() and p.due<=now()+
          case when (select count(*) from rwabit.asset where schedule?'claimedDue')>=3
               then interval '15 seconds' else interval '5 seconds' end
          and not coalesce(p.schedule?'claimedDue',false))
      order by case when last_served<${Date.now() - 60000} then 0 when c.lane='priority' then 1
        when c.recovery is not null then 2 when c.lane='recurring' then 3 else 4 end,
        case when last_served<${Date.now() - 60000} then last_served else 0 end,
        case when c.lane!='priority' then c.recovery end nulls last,c.due,a.id
      limit 1 for update of a skip locked
    ), claimed as (
      update rwabit.asset a set schedule=coalesce(a.schedule,'{}')||jsonb_build_object('claimedDue',c.scheduled),due=now()+interval '2 minutes'
      from chosen c where c.id=a.id and not coalesce(a.schedule?'claimedDue',false)
      returning a.id,a.verified,a.tier,a.mapped,a.scanned,c.scheduled,c.lane,c.recovery,
        jsonb_build_object('data',a.data,'tokens',a.tokens,'aliases',a.schedule->'aliases',
          'batchCoverage',a.schedule->'batchCoverage') metadata,
        (a.schedule-array['aliases','batchCoverage','dexRejections','dexTicker','claimedDue','error','priorSpread','priorMarkets'])
          ||jsonb_build_object('dexTicker',case when jsonb_typeof(a.schedule->'dexTicker')='object' then (a.schedule->'dexTicker')-'rows'-'times' end) schedule
    ), debt as (
      insert into rwabit.control(id,data) select 'queue-service',jsonb_build_object(lane,${Date.now()}::bigint) from claimed
      on conflict(id) do update set data=control.data||excluded.data,at=now()
    ), hashed as materialized (
      select *, encode(sha256(convert_to(metadata::text,'UTF8')),'hex') digest from claimed
    ) select (to_jsonb(h)-'metadata')||case when digest=any(${db.array([...offered.keys()])}::text[])
        then '{}'::jsonb else jsonb_build_object('payload',metadata) end job from hashed h`;
  const job = result?.job as import("postgres").Row | undefined;
  if (!job) return;
  const payload = job.payload ?? offered.get(job.digest);
  if (!job.payload || Buffer.byteLength(JSON.stringify(payload)) <= 32768) {
    remembered.delete(job.digest);
    remembered.set(job.digest, payload);
    if (remembered.size > 96)
      remembered.delete(remembered.keys().next().value!);
  }
  const { data, tokens, aliases, batchCoverage } = structuredClone(payload);
  job.data = data;
  job.tokens = tokens;
  Object.assign(job.schedule, { aliases, batchCoverage });
  delete job.payload;
  if (job?.recovery) recovery.splice(recovery.indexOf(job.id), 1);
  return job;
}
export async function discovery(db: Sql) {
  const [r] = await db<
    {
      candidates: number;
      inspected: number;
      pending: number;
      verified_solana: number;
      without_product: number;
      without_comparable: number;
      awaiting_retry: number;
      unresolved_initial: number;
    }[]
  >`select count(*)::int candidates,count(*) filter(where ${inspected(db)})::int inspected,
 count(*) filter(where not ${inspected(db)})::int pending,count(*) filter(where verified and tokens!='[]')::int verified_solana,
 count(*) filter(where mapped is not null and tokens='[]')::int without_product,
 count(*) filter(where verified and (schedule->>'routes')::int=0 and not coalesce((schedule->>'awaitingFreshPair')::boolean,false))::int without_comparable,
 count(*) filter(where schedule->>'retry' is not null or (verified and partial))::int awaiting_retry,
 count(*) filter(where not ${inspected(db)} and (schedule->>'retry' is not null or (verified and partial)))::int unresolved_initial
 from rwabit.asset where data?'listing'`;
  return {
    ...r,
    percent: r.candidates
      ? Number(((100 * r.inspected) / r.candidates).toFixed(2))
      : null,
  };
}
export async function announceDiscovery(db: Sql) {
  const [r] = await db`insert into rwabit.control(id,data)
 select 'initial-market-discovery-completed',to_jsonb(count(*)) from rwabit.asset where data?'listing'
 having count(*)>0 and bool_and(${inspected(db)}) and not exists(select 1 from rwabit.control where id='initial-market-discovery-completed') on conflict do nothing returning id`;
  if (r) console.log("Initial market discovery completed");
}
export async function recordMinute(db: Sql, metrics: Record<string, number>) {
  const minute = new Date().toISOString().slice(0, 16);
  await db`insert into rwabit.control(id,data) values(${"worker-minute:" + minute},${JSON.stringify(metrics)}::text::jsonb) on conflict(id) do update set at=now(),data=control.data || (select jsonb_object_agg(k,case when lower(k) like '%maxdelayms' then greatest(coalesce((control.data->>k)::bigint,0),v::bigint) else coalesce((control.data->>k)::bigint,0)+v::bigint end) from jsonb_each_text(excluded.data) m(k,v))`;
}
