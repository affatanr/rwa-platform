import { flushEgress } from "../src/db/egress";
import { liveWorker } from "../src/worker/live";
import { stockWindow } from "../src/worker/alpaca";
import { connect, identity } from "../src/db/client";
import { coverageSchema } from "../src/db/readiness";
import { Provider } from "../src/worker/budget";
import { AssetScanError, operatorReason } from "../src/worker/errors";
import {
  announceDiscovery,
  recordMinute,
  restoreClaims,
} from "../src/worker/queue";
import { cycle, dexStep } from "../src/worker/pipeline";
import { maintainWhileDisabled } from "./maintenance-worker";
import { verificationLimit, verifyBatches } from "../src/worker/verify-batches";
import {
  dexVerificationLimit,
  verifyDexOptimization,
} from "../src/worker/verify-dex-optimization";
const verifyBatch = process.argv.includes("--verify-batches");
const verifyDex = process.argv.includes("--verify-dex-optimization");
const verify = verifyBatch || verifyDex;
const oneDexStep = process.argv.includes("--dex-step");
const smoke = process.argv.includes("--smoke");
async function main() {
  if (
    verify &&
    ((verifyBatch && verifyDex) ||
      oneDexStep ||
      smoke ||
      process.env.INGEST_ENABLED !== "true")
  )
    throw Error(
      "Batch verification requires enabled ingestion and standalone mode",
    );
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
  let databaseStatements = 0;
  const db = connect(url, () => databaseStatements++, "worker");
  const shutdown = new AbortController();
  let stopping = false;
  process.once("SIGINT", () => {
    stopping = true;
    shutdown.abort();
  });
  process.once("SIGTERM", () => {
    stopping = true;
    shutdown.abort();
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
        if (verify) process.exitCode = 1;
        return;
      }
      if (verify) {
        try {
          if (verifyDex) {
            const report = await verifyDexOptimization(
              db,
              new Provider(db, false, r.pid, dexVerificationLimit),
              () => stopping,
            );
            console.log(JSON.stringify(report, null, 2));
            if (report.stopped) process.exitCode = 1;
          } else {
            const report = await verifyBatches(
              db,
              new Provider(db, false, r.pid, verificationLimit),
              () => stopping,
            );
            console.log(JSON.stringify(report, null, 2));
            if (
              report.stopped ||
              !report.cex?.equivalentCoverage ||
              !report.dex?.equivalentCoverage
            )
              process.exitCode = 1;
          }
        } finally {
          await pinned`select pg_advisory_unlock(7340023)`;
        }
        return;
      }
      const restoredClaims = await restoreClaims(db);
      const startedAt = Date.now();
      await db`insert into rwabit.control(id,data) values('worker-runtime',jsonb_build_object('startedAt',now(),'heartbeatAt',now(),'restarts',0,'restoredClaims',${restoredClaims}::int,'processingMs',0,'idleMs',0,'uptimeMs',0)) on conflict(id) do update set data=(rwabit.control.data-'stoppedAt'-'alpaca'-'databaseStatements'-'completedCycles')||jsonb_build_object('startedAt',now(),'heartbeatAt',now(),'restarts',coalesce((rwabit.control.data->>'restarts')::int,0)+1,'restoredClaims',coalesce((rwabit.control.data->>'restoredClaims')::int,0)+${restoredClaims}::int,'processingMs',0,'idleMs',0,'uptimeMs',0),at=now()`;
      await announceDiscovery(db);
      const p = new Provider(db, smoke, r.pid);

      let scans = 0,
        failures = 0,
        processingMs = 0,
        idleMs = 0,
        lastHeartbeat = startedAt;
      const workStartStatements = databaseStatements;
      async function heartbeat(now: number) {
        if (now - lastHeartbeat < 10000) return;
        await db`update rwabit.control set data=data||jsonb_build_object('heartbeatAt',now(),
          'uptimeMs',${now - startedAt}::bigint,'processingMs',${processingMs}::bigint,'idleMs',${idleMs}::bigint,
          'alpaca',${JSON.stringify(stockWindow.stats())}::text::jsonb,'databaseStatements',${databaseStatements - workStartStatements}::bigint,'completedCycles',${scans}::bigint)
          where id='worker-runtime'`;
        lastHeartbeat = now;
      }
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
        if (!smoke) {
          await liveWorker(db, p, shutdown.signal, async (busy, completed) => {
            scans = completed;
            processingMs = busy;
            idleMs = Math.max(0, Date.now() - startedAt - busy);
            await heartbeat(Date.now());
          });
          return;
        }
        do {
          const cycleStarted = Date.now();
          try {
            const oldAttempts = p.attempts;
            const ran = await cycle(db, p);
            const cycleDuration = Date.now() - cycleStarted;
            processingMs += cycleDuration;
            if (smoke && !ran && oldAttempts === p.attempts) break;
            if (ran) scans++;
            failures = 0;
            await heartbeat(Date.now());
            if (!smoke && !ran) {
              const waitStarted = Date.now();
              await new Promise((r) => setTimeout(r, 5000));
              idleMs += Date.now() - waitStarted;
            }
          } catch (err) {
            failures++;
            processingMs += Date.now() - cycleStarted;
            await heartbeat(Date.now());
            if (!(err instanceof AssetScanError))
              await db`insert into rwabit.scan(pages,partial,outcome) values(0,true,'cycle failed')`.catch(
                () => {},
              );
            console.error("Worker cycle paused.", operatorReason(err));
            if (smoke || p.blocked) throw err;
            const waitStarted = Date.now();
            await new Promise((r) =>
              setTimeout(
                r,
                Math.min(600000, 15000 * 2 ** Math.min(failures, 5)),
              ),
            );
            idleMs += Date.now() - waitStarted;
          }
        } while (!stopping && (!smoke || (scans < 3 && p.attempts < 27)));
      } finally {
        const elapsedMs = Date.now() - startedAt;
        await db`update rwabit.control set data=data||jsonb_build_object('stoppedAt',now(),'heartbeatAt',now(),'uptimeMs',${elapsedMs}::bigint,'processingMs',${processingMs}::bigint,'idleMs',${idleMs}::bigint,
          'alpaca',${JSON.stringify(stockWindow.stats())}::text::jsonb,'databaseStatements',${databaseStatements - workStartStatements}::bigint,'completedCycles',${scans}::bigint) where id='worker-runtime'`;
        if (restoredClaims) await recordMinute(db, { restoredClaims });
        console.log({ upstreamAttempts: p.attempts, completedScans: scans });
        await pinned`select pg_advisory_unlock(7340023)`;
      }
    } finally {
      pinned.release();
    }
  } finally {
    await flushEgress(db);
    await db.end();
  }
}
main().catch((error) => {
  console.error("Worker stopped.", operatorReason(error));
  process.exitCode = 1;
});
