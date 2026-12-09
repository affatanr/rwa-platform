import { connect, identity } from "../src/db/client";
import { coverageSchema } from "../src/db/readiness";
import { Provider } from "../src/worker/budget";
import { AssetScanError, operatorReason } from "../src/worker/errors";
import { announceDiscovery, restoreClaims } from "../src/worker/queue";
import { cycle, dexStep } from "../src/worker/pipeline";
import { maintainWhileDisabled } from "./maintenance-worker";
const oneDexStep = process.argv.includes("--dex-step");
const smoke = process.argv.includes("--smoke");
async function main() {
  if (oneDexStep && (smoke || process.env.INGEST_ENABLED !== "true"))
    throw Error("DEX step requires enabled ingestion");
  if (!smoke && process.env.INGEST_ENABLED !== "true") {
    console.log("Ingestion disabled. Running database maintenance only.");
    const controller = new AbortController();
    process.once("SIGTERM", () => controller.abort());
    process.once("SIGINT", () => controller.abort());
    return maintainWhileDisabled(controller.signal);
  }
  const url = process.env.WORKER_DATABASE_URL || process.env.DATABASE_URL;
  const db = connect(url);
  let stopping = false;
  process.once("SIGINT", () => {
    stopping = true;
  });
  process.once("SIGTERM", () => {
    stopping = true;
  });
  try {
    const target = await identity(url, db);
    if (target.unrelatedObjects) throw Error("Database identity");
    if ((await coverageSchema(db)) === "pending") {
      console.error("Coverage migration pending. Worker startup paused.");
      process.exitCode = 1;
      return;
    }
    const pinned = await db.reserve();
    try {
      const [r] =
        await pinned`select pg_try_advisory_lock(7340023) as owned,pg_backend_pid() as pid`;
      if (!r.owned) {
        console.log("Worker already active");
        return;
      }
      await restoreClaims(db);
      await announceDiscovery(db);
      const p = new Provider(db, smoke, r.pid);
      let scans = 0,
        failures = 0;
      try {
        if (oneDexStep) {
          const advanced = await dexStep(db, p);
          console.log(
            advanced
              ? "DEX backfill advanced one page or batch."
              : "No eligible DEX work due.",
          );
          return;
        }
        do {
          try {
            const oldAttempts = p.attempts;
            const ran = await cycle(db, p, !smoke);
            if (smoke && !ran && oldAttempts === p.attempts) break;
            if (ran) scans++;
            failures = 0;
            if (!smoke && !ran) await new Promise((r) => setTimeout(r, 5000));
          } catch (err) {
            failures++;
            if (!(err instanceof AssetScanError))
              await db`insert into rwabit.scan(pages,partial,outcome) values(0,true,'cycle failed')`.catch(
                () => {},
              );
            console.error("Worker cycle paused.", operatorReason(err));
            if (smoke || p.blocked) throw err;
            await new Promise((r) =>
              setTimeout(
                r,
                Math.min(600000, 15000 * 2 ** Math.min(failures, 5)),
              ),
            );
          }
        } while (!stopping && (!smoke || (scans < 3 && p.attempts < 27)));
      } finally {
        console.log({ upstreamAttempts: p.attempts, completedScans: scans });
        await pinned`select pg_advisory_unlock(7340023)`;
      }
    } finally {
      pinned.release();
    }
  } finally {
    await db.end();
  }
}
main().catch((error) => {
  console.error("Worker stopped.", operatorReason(error));
  process.exitCode = 1;
});
