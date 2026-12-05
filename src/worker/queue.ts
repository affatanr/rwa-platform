import type { Sql } from "postgres";

export const inspected = (db: Sql) =>
  db`(coalesce(schedule?'firstInspected',false) or coalesce(schedule?'markets',false) or (mapped is not null and tokens='[]'))`;
export async function claimDue(db: Sql) {
  // Six priority starts for every guaranteed background and first-inspection
  // turn. Empty lanes lend their slot. The cursor survives worker restarts.
  return db.begin(async (tx) => {
    const [position] =
      await tx`select data from rwabit.control where id='queue-cursor'`;
    const cursor = Number(position?.data ?? 0) % 8;
    const turn =
      cursor === 3 ? "discovery" : cursor === 7 ? "background" : "priority";
    const [job] = await tx`with candidates as (
      select id,due,case when coalesce(schedule->>'retry','')='venue' then 'priority'
      when not ${inspected(tx as unknown as Sql)} then 'discovery'
      when tier in (0,1) then 'priority' else 'background' end lane
      from rwabit.asset where due<=now() and (data->'listing'->>'expires')::timestamptz>now()
    ), chosen as (
      select a.id,c.due scheduled,c.lane from candidates c join rwabit.asset a on a.id=c.id
      order by case when c.lane=${turn} then 0 when c.lane='priority' then 1 when c.lane='background' then 2 else 3 end,c.due,a.id limit 1 for update of a skip locked
    ) update rwabit.asset a set due=now()+interval '2 minutes' from chosen c where c.id=a.id returning a.*,c.scheduled,c.lane`;
    if (job)
      await tx`insert into rwabit.control(id,data) values('queue-cursor',to_jsonb(${(cursor + 1) % 8}::int)) on conflict(id) do update set data=excluded.data,at=now()`;
    return job;
  });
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
