import { activateEgress } from "./egress";
import type { Sql } from "postgres";

// A complete foundation is safe to serve in setup mode. A partially migrated
// database or a failed connection must surface as an operational failure.
export async function coverageSchema(db: Sql): Promise<"ready" | "pending"> {
  const [row] = await db`select
    count(*) filter(where relkind='r' and relname in ('asset','market','route','sample','hourly','quota','scan','control'))::int as foundation,
    count(*) filter(where relkind='v' and relname in ('eligible_asset','eligible_market','eligible_route'))::int as views,
    count(*) filter(where relkind='r' and relname='tier_activity')::int as activity,
    exists(select 1 from pg_attribute where attrelid=to_regclass('rwabit.asset') and attname='verified' and not attisdropped) as verified
    from pg_class where relnamespace=to_regnamespace('rwabit')`;
  if (
    row.foundation === 8 &&
    row.views === 3 &&
    row.activity === 1 &&
    row.verified
  ) {
    activateEgress(db);
    return "ready";
  }
  if (
    row.foundation === 8 &&
    row.views === 0 &&
    row.activity === 0 &&
    !row.verified
  )
    return "pending";
  throw Error("Incomplete coverage schema");
}
