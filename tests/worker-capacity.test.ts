import { expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { rebalance } from "../src/worker/ranking";
import { workerStatus } from "../src/worker/status";

// Replay the recorded five complete minutes against an isolated synthetic
// universe. No hosted credentials, network feeds, or copied market data.
it("persists a feasible replan for the observed recovery load and distinguishes target pressure from measured delivery", async () => {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  const db = postgres(
    "postgres://postgres@" + server.getServerConn() + "/postgres",
    { max: 1, prepare: false, onnotice: () => {} },
  );
  try {
    await migrate(drizzle(db), {
      migrationsFolder: "drizzle",
      migrationsSchema: "rwabit_migrations",
    });
    const period = new Date(Date.now() - 13 * 86400000).toISOString();
    const end = new Date(Date.now() + 17 * 86400000).toISOString();
    vi.stubEnv("COINGECKO_PERIOD_START", period);
    vi.stubEnv("COINGECKO_PERIOD_END", end);
    vi.stubEnv("RWABIT_PRIORITY_MIN_VOLUME_USD", "0");
    await db`insert into rwabit.quota(period,period_end,used,service,ceiling) values(${period},${end},16088,6808,500000)`;
    await db`insert into rwabit.asset(id,name,symbol,tier,verified,tokens,data,schedule,due)
   select 's'||i,'Stock'||i,'S'||i,t,i<=678,
     case when i<=678 then jsonb_build_array(jsonb_build_object('id','t'||i,'mint','m'||i)) else '[]'::jsonb end,
     jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),
     jsonb_build_object('firstInspected',now(),'assigned',true,'markets',case when i<=47 then 2 when i<=130 then 1 else 0 end,
       'routes',case when i<=47 then 1 else 0 end,'interval',205),now()+interval '1 minute'
   from generate_series(1,979) i cross join lateral (select case when i=1 then 0 when i<=4 then 1 when i<=47 then 2 when i<=130 then 3 else 4 end t) x`;
    await db`insert into rwabit.market(id,asset,mint,venue,observed,data)
    select 's'||i||'-'||v,'s'||i,'m'||i,'v'||v,now(),
     jsonb_build_object('venue','v'||v,'family','v'||v,'mint','m'||i,'coin','t'||i,'issuer','fixture',
       'kind','CEX','quoteId','tether','at',now(),'observed',now(),'interval',60,'nativePrice',100+v)
    from generate_series(1,4) i cross join generate_series(0,5) v`;
    await db`insert into rwabit.route(id,asset,mode,lower,higher,since,seen,data,spread)
    select h.id,l.asset,'exchange',l.id,h.id,now(),now(),jsonb_build_object('low',l.data,'high',h.data),
       case when l.asset='s1' then 4 else 2 end
    from rwabit.market l join rwabit.market h on l.asset=h.asset and h.venue<>'v0' where l.venue='v0'`;
    await db`insert into rwabit.control(id,data) values
    ('worker-runtime',jsonb_build_object('startedAt',now()-interval '6 minutes','heartbeatAt',now())),
    ('tier-plan','{"intervals":[60,120,205,21600,1209600],"capacityOverload":false}'::jsonb)`;
    await db`insert into rwabit.control(id,data)
     select 'worker-minute:'||to_char((now() at time zone 'UTC')-i*interval '1 minute','YYYY-MM-DD"T"HH24:MI'),
       jsonb_build_object('busyMs',ms,'successful',n,'recurringCompleted',n,'jobs',n)
     from (values (5,1,53416),(4,3,65441),(3,5,56515),(2,7,65869),(1,8,52450)) b(i,n,ms)`;
    const before = await workerStatus(db);
    expect(before.throughput.scheduledRecurringScansPerMinute).toBe(15.34);
    expect(before.throughput.sufficientForRecurringDemand).toBe(false);
    expect(before.throughput.completeActiveMinutes).toMatchObject({
      minutes: 5,
      recurringPerMinute: 4.8,
      sufficientForRecurringDemand: false,
    });
    expect(before.deadlineCompliance.overload).toContain(
      "Measured recurring throughput is below scheduled demand",
    );
    await rebalance(db, true);
    const after = await workerStatus(db);
    expect(after.plan).toMatchObject({
      counts: [1, 3, 43, 83, 548],
      intervals: [120, 180, 972, 21600, 1209600],
      capacityOverload: true,
      capacityEvidence: { minutes: 5, successes: 24, scanProcessingMs: 293691 },
    });
    expect(after.throughput.scheduledRecurringScansPerMinute).toBe(4.41);
    expect(
      after.throughput.completeActiveMinutes.sufficientForRecurringDemand,
    ).toBe(true);
    expect(after.throughput.sufficientForRecurringDemand).toBe(true);
    expect(
      after.throughput.rollingWindowSufficientForRecurringDemand,
    ).toBeNull();
    expect(after.plan.forecastTotal).toBeLessThanOrEqual(450000);
    const [check] =
      await db`select count(*)::int as assets,count(*) filter(where due>now()+interval '1 minute')::int as deferred from rwabit.eligible_asset where tier=2 and schedule->>'interval'='972'`;
    expect(check).toMatchObject({ assets: 43, deferred: 0 });
    await db`update rwabit.control set data=data||'{"egressWaitMs":10000}'::jsonb where id like 'worker-minute:%'`;
    const paced = await rebalance(db, true);
    expect(paced.intervals[2]).toBeGreaterThan(after.plan.intervals[2]);
    expect(paced.forecastTotal).toBeLessThanOrEqual(after.plan.forecastTotal);
    expect((await workerStatus(db)).plan.capacityEvidence.egressWaitMs).toBe(
      50000,
    );
  } finally {
    vi.unstubAllEnvs();
    await db.end();
    await server.stop();
    await pg.close();
  }
});
