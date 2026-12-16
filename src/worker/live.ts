import { backgroundDelay, flushEgress, workerDelay } from "../db/egress";
import type { Sql } from "postgres";
import { setTimeout as sleep } from "node:timers/promises";
import type { Provider } from "./budget";
import { claimDue, recoveryAssets, recordMinute } from "./queue";
import { planWork, runScan, runDex, upkeep } from "./pipeline";
import { stockConfigured, stockStep } from "./stock";
import { stockHistoryStep } from "./stock-history";
import { stockWindow } from "./alpaca";
import { operatorReason } from "./errors";
import { storageHealth } from "../db/policy";

// Each slot owns one outstanding operation. A slow page chain occupies one
// slot, not the whole scanner. Abort only interrupts idle waits: drain all
// started transactions and requests before releasing the leader connection.
export async function runSlots(
  signal: AbortSignal,
  jobs: Record<string, () => Promise<number>>,
  blocked: () => boolean,
) {
  await Promise.all(
    Object.entries(jobs).map(async ([name, run]) => {
      let failures = 0;
      while (!signal.aborted && !blocked()) {
        let delay = 0;
        try {
          delay = await run();
          failures = 0;
        } catch (error) {
          failures++;
          delay = Math.min(120000, 2000 * 2 ** Math.min(6, failures));
          console.warn("Worker lane paused", name, operatorReason(error));
        }
        if (delay > 0 && !signal.aborted && !blocked())
          await sleep(delay, undefined, { signal }).catch(() => {});
      }
    }),
  );
}
// Serialize just the short claim statement. After an empty claim the other
// three lanes share the idle interval. Provider fetches remain concurrent.
export function claimGate(claim = claimDue) {
  let gate = Promise.resolve(),
    idleUntil = 0;
  return (db: Sql, recovery: string[] = []) => {
    const result = gate.then(async () => {
      if (Date.now() < idleUntil) return;
      const job = await claim(db, recovery);
      if (!job) idleUntil = Date.now() + 4500;
      return job;
    });
    gate = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
export async function liveWorker(
  db: Sql,
  p: Provider,
  signal: AbortSignal,
  report: (busy: number, scans: number) => Promise<void>,
) {
  // Restore pacing debt before accepting work, including on rapid restarts.
  await flushEgress(db);
  let state: Awaited<ReturnType<typeof planWork>> | undefined;
  const cohort = await recoveryAssets(db);
  const started = Date.now();
  let active = 0,
    measured = started,
    busyMs = 0,
    pacedUntil = 0,
    pacedMs = 0,
    reportedPacing = 0,
    completed = 0,
    reported = 0;
  const busy = (change: number) => {
    const now = Date.now();
    if (active) busyMs += now - measured;
    // Four lanes can wait on the same byte allowance. Count only elapsed
    // wall time with no job already in progress, once across all lanes.
    else pacedMs += Math.max(0, Math.min(now, pacedUntil) - measured);
    measured = now;
    active += change;
  };
  const checkpoint = async () => {
    busy(0);
    const mark = busyMs,
      paced = pacedMs;
    if (mark === reported && paced === reportedPacing) return;
    await recordMinute(db, {
      busyMs: mark - reported,
      egressWaitMs: paced - reportedPacing,
    });
    reported = mark;
    reportedPacing = paced;
  };
  const claim = claimGate();
  let discoveryAt = 0;
  const recurring = async () => {
    if (!state?.plan.regular) return 1000;
    const ran = await p.scoped(() =>
      runScan(
        db,
        p,
        state!.plan.intervals,
        state!.health,
        true,
        Date.now() - started < 300000 ? cohort : [],
        busy,
        claim,
      ),
    );
    if (ran) completed++;
    return ran ? 0 : 4500;
  };
  const jobs: Record<string, () => Promise<number>> = {
    planning: async () => {
      try {
        state = await planWork(db, p);
      } catch (e) {
        state = undefined;
        throw e;
      }
      return 45000;
    },
    catalog: async () => {
      if (!state) return 1000;
      await upkeep(db, p, state.health.mode === "normal");
      return 60000;
    },
    markets1: recurring,
    markets2: recurring,
    markets3: recurring,
    markets4: recurring,
    dex: async () => {
      if (!state?.plan.regular || state.health.pauseHistory) return 5000;
      const discovery = Date.now() >= discoveryAt;
      if (discovery) discoveryAt = Date.now() + backgroundDelay();
      const advanced = await p.scoped(() => runDex(db, p, discovery));
      return advanced ? 20000 : 45000;
    },
    heartbeat: async () => {
      await checkpoint();
      await report(busyMs, completed);
      return 10000;
    },
  };
  if (stockConfigured()) {
    jobs.references = async () => {
      return (await stockStep(db, p)) ?? 30000;
    };
    jobs.history = async () => {
      if ((state?.health ?? (await storageHealth(db))).pauseHistory)
        return 60000;
      return Math.max(
        await stockHistoryStep(db, p, signal),
        stockWindow.historyDelay,
        backgroundDelay(),
      );
    };
  }
  for (const [name, run] of Object.entries(jobs)) {
    if (name === "heartbeat") continue;
    jobs[name] = async () => {
      const wait = workerDelay(db);
      if (wait && name.startsWith("markets")) {
        busy(0);
        pacedUntil = Math.max(pacedUntil, Date.now() + wait);
      }
      return wait || run();
    };
  }
  await runSlots(signal, jobs, () => p.blocked);
  await checkpoint();
  await report(busyMs, completed);
  if (p.blocked) throw Error("Provider unavailable");
}
