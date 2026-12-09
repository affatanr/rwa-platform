import type { Sql } from "postgres";
import { stableMints } from "../worker/quotes";

// Public reads also recheck evidence. A second eligible pool, a changed owner,
// or an omitted pool in a later batch invalidates a previously accepted alias.
export function currentDexLeg(db: Sql, leg: ReturnType<Sql>) {
  return db`(${leg}->>'kind'='CEX' or (${leg}->>'kind'='DEX' and
  (${leg}->>'pool',${leg}->>'asset',${leg}->>'coin',${leg}->>'issuer',${leg}->>'mint',${leg}->>'venue',${leg}->>'quoteId',coalesce(${leg}->>'poolExplicit','false')='true') in (
    select p.pool,p.asset,p.coin,p.issuer,p.base,p.dex,p.quote_id,selection.explicit
    from (
      select c.data->>'pool' pool,m.id asset,c.data->>'coin' coin,c.data->>'issuer' issuer,c.data->>'base' base,
      c.data->>'dex' dex,c.data->>'quoteId' quote_id,
      count(*) over(partition by m.id,c.data->>'coin',c.data->>'issuer',c.data->>'base',c.data->>'dex',c.data->>'quoteId') pool_count
      from rwabit.control c join
      (select a.id,t,count(*) over(partition by upper(t->>'mint')) owners from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t) m
      on m.owners=1 and m.id=c.data->>'asset' and m.t->>'id'=c.data->>'coin' and m.t->>'issuer'=c.data->>'issuer' and m.t->>'mint'=c.data->>'base'
      where c.id like 'dex-pool:%' and (c.data->>'verified')::bigint>extract(epoch from now()-interval '7 days')*1000
      and ((c.data->>'quoteId'='usd-coin' and c.data->>'quote'=${stableMints["usd-coin"].mint})
        or (c.data->>'quoteId'='tether' and c.data->>'quote'=${stableMints.tether.mint}))
    ) p cross join(values(true),(false)) selection(explicit)
    where selection.explicit or p.pool_count=1
  )))`;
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
