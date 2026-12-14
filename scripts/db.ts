import { diagnosticTarget } from "./read-target";
import { connect, identity } from "../src/db/client";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { coverageSchema } from "../src/db/readiness";
import { maintenance } from "../src/db/maintenance";
import { workerStatus } from "../src/worker/status";
async function main() {
  const action = process.argv[2];
  const url =
    (action === "migrate" && process.env.DATABASE_MIGRATION_URL) ||
    (["check", "status", "activity"].includes(action)
      ? diagnosticTarget()
      : process.env.DATABASE_URL);
  if (!url) throw Error("Database configuration missing");
  const db = connect(url);
  try {
    const report = await identity(url, db);
    console.log("Identity verified", report);
    if (
      report.unrelatedObjects &&
      (action === "migrate" ||
        (action === "maintenance" && process.argv.includes("--apply")))
    )
      throw Error("Unrelated database objects");
    if (action === "check") {
      const [schema] =
        await db`select to_regnamespace('rwabit') is not null as present`;
      console.log(
        "Verified coverage schema",
        schema.present
          ? await coverageSchema(db)
          : "awaiting initial migration",
      );
    }
    if (action === "migrate") {
      await migrate(drizzle(db), {
        migrationsFolder: "drizzle",
        migrationsSchema: "rwabit_migrations",
      });
      console.log("Versioned migrations applied");
    }
    if (action === "maintenance")
      console.log(await maintenance(db, process.argv.includes("--apply")));
    if (action === "status" || action === "activity") {
      if ((await coverageSchema(db)) !== "ready") {
        console.log("Coverage migration pending.");
        return;
      }
      const output =
        action === "activity"
          ? await db.begin("read only", async (tx) => ({
              assetTransitions:
                await tx`select asset,at,data from rwabit.tier_activity order by id desc limit 25`,
              routePriorities:
                await tx`select at,data from rwabit.control where id='route-priorities'`,
              backfill:
                await tx`select at,data-'staged' as data from rwabit.control where id like 'dex-job:%' order by at desc limit 5`,
            }))
          : await db.begin("read only", (tx) =>
              workerStatus(tx as unknown as typeof db),
            );
      console.log(JSON.stringify(output, null, 2));
    }
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  const messages = new Map([
    [
      "Database configuration missing",
      "DATABASE_URL is missing or empty. Check for duplicate entries in .env.",
    ],
    [
      "Database target cannot be verified",
      "Database project reference or target mismatch.",
    ],
    [
      "Unexpected database identity",
      "Read-only database identity check failed.",
    ],
    [
      "Incomplete coverage schema",
      "Incomplete coverage schema. Check applied migrations.",
    ],
  ]);
  console.error(
    "Database operation stopped.",
    messages.get(e?.message) ??
      (/^[A-Z0-9_]{2,32}$/.test(e.code)
        ? e.code
        : "Verification or operation failed"),
  );
  process.exitCode = 1;
});
