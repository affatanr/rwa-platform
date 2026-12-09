import type { Sql } from "postgres";
// A labeled native-price series can serve the asset chart once observations
// span six hours. Keep the provider aggregate as the sparse-history fallback.
export async function localHistoryMarket(db: Sql, asset: string) {
  const [market] =
    await db`select m.id,m.data->>'name' venue,m.data->>'symbol' symbol,m.data->>'quote' quote
 from rwabit.eligible_market m join rwabit.sample s on s.market=m.id and s.at>now()-interval '48 hours'
 where m.asset=${asset} and m.venue<>'ondo_global_markets' and m.data->>'kind'='CEX' and m.data->>'quoteId' in ('usd-coin','tether')
 group by m.id,m.data having count(*)>=12 and max(s.at)-min(s.at)>=interval '6 hours' and max(s.at)>now()-interval '1 hour'
 order by count(*) desc,m.id limit 1`;
  return market;
}
