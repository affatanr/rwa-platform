import { it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import type { Sql } from "postgres";
import { maintenance } from "../src/db/maintenance";
it("applies migration, isolates privileges and aggregates before bounded cleanup", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(readFileSync("drizzle/0000_foundation.sql", "utf8"));
    await pg.exec(readFileSync("drizzle/0001_coverage_schedule.sql", "utf8"));
    const r = await pg.query<{ n: number }>(
      "select count(*)::int n from pg_class c join pg_namespace n on c.relnamespace=n.oid where n.nspname='rwabit' and c.relrowsecurity",
    );
    expect(r.rows[0].n).toBe(9);
    await pg.exec(
      "insert into rwabit.asset(id,name,symbol,data) values('s','Stock','S','{}');insert into rwabit.market(id,asset,mint,venue,data,observed) values('m','s','mint','venue','{}',now());insert into rwabit.sample values('m',date_trunc('hour',now())-interval '50 hours',2),('m',date_trunc('hour',now())-interval '50 hours'+interval '1 minute',3)",
    );
    const tag = async (parts: TemplateStringsArray, ...params: unknown[]) => {
      const q = await pg.query(
        parts.reduce((s, p, i) => s + (i ? "$" + i : "") + p, ""),
        params,
      );
      return Object.assign(q.rows, { count: q.affectedRows });
    };
    const db = Object.assign(tag, {
      begin: async (fn: (tx: typeof tag) => Promise<unknown>) => {
        await pg.exec("begin");
        try {
          const value = await fn(tag);
          await pg.exec("commit");
          return value;
        } catch (e) {
          await pg.exec("rollback");
          throw e;
        }
      },
    }) as unknown as Sql;
    expect(await maintenance(db, false)).toHaveProperty("dryRun", true);
    await maintenance(db, true);
    await maintenance(db, true);
    expect(
      (await pg.query("select count,open,close from rwabit.hourly")).rows,
    ).toEqual([{ count: 2, open: "2", close: "3" }]);
    expect((await pg.query("select * from rwabit.sample")).rows).toHaveLength(
      0,
    );
  } finally {
    await pg.close();
  }
});
