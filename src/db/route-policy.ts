import type { Sql } from "postgres";

// Public reads also recheck evidence. A second eligible pool, a changed owner,
// or an omitted pool in a later batch invalidates a previously accepted alias.
export function currentDexLeg(db: Sql, leg: ReturnType<Sql>) {
  return db`(${leg}->>'kind'='CEX' or (${leg}->>'kind'='DEX' and
 (${leg}->>'pool',${leg}->>'asset',${leg}->>'coin',${leg}->>'issuer',${leg}->>'mint',${leg}->>'venue',${leg}->>'quoteId') in
 (select min(c.data->>'pool'),c.data->>'asset',c.data->>'coin',c.data->>'issuer',c.data->>'base',c.data->>'dex',c.data->>'quoteId'
 from rwabit.control c join
 (select a.id,t,count(*) over(partition by upper(t->>'mint')) owners from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t) m
 on m.owners=1 and m.id=c.data->>'asset' and m.t->>'id'=c.data->>'coin' and m.t->>'issuer'=c.data->>'issuer' and m.t->>'mint'=c.data->>'base'
 where c.id like 'dex-pool:%' and (c.data->>'verified')::bigint>extract(epoch from now()-interval '7 days')*1000
 group by 2,3,4,5,6,7 having count(*)=1)))`;
}
export const currentRoute = (db: Sql) => {
  const leg = (
    side: string,
  ) => db`((data->${side}::text->>'at')::timestamptz between now()-interval '15 minutes' and now()+interval '30 seconds' and
 (data->${side}::text->>'observed')::timestamptz between now()-greatest(300,2*(data->${side}::text->>'interval')::int)*interval '1 second' and now()+interval '30 seconds')`;
  return db`closed is null and mode='exchange' and spread>=0.25 and data->'low'->>'quoteId' in ('usd-coin','tether') and data->'low'->>'quoteId'=data->'high'->>'quoteId'
 and data->'low'->>'mint'=data->'high'->>'mint' and data->'low'->>'issuer'=data->'high'->>'issuer' and data->'low'->>'coin'=data->'high'->>'coin'
 and ${currentDexLeg(db, db`(data->'low')`)} and ${currentDexLeg(db, db`(data->'high')`)} and ${leg("low")} and ${leg("high")}`;
};
