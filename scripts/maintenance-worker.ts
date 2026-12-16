import { flushEgress } from "../src/db/egress";
import { connect, identity } from "../src/db/client";
import { coverageSchema } from "../src/db/readiness";
import { scheduledMaintenance } from "../src/db/maintenance";
export async function maintainWhileDisabled(signal: AbortSignal) {
  const url = process.env.WORKER_DATABASE_URL || process.env.DATABASE_URL;
  const db = connect(url, undefined, "worker");
  try {
    const target = await identity(url, db);
    if (target.unrelatedObjects) throw Error("Database target unverified");
    while (!signal.aborted) {
      if ((await coverageSchema(db)) === "ready")
        await scheduledMaintenance(db, 86400000);
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const finish = () => {
          clearTimeout(t);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const t = setTimeout(finish, 60000);
        signal.addEventListener("abort", finish, { once: true });
      });
    }
  } finally {
    await flushEgress(db);
    await db.end();
  }
}
