import type { Sql } from "postgres";
import { setTimeout as sleep } from "node:timers/promises";
import type { Provider } from "./budget";
import { recoveryAssets, recordMinute } from "./queue";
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
export async function liveWorker(
  db: Sql,
  p: Provider,
  signal: AbortSignal,
  report: (busy: number, scans: number) => Promise<void>,
) {
  let state: Awaited<ReturnType<typeof planWork>> | undefined;
  const cohort = await recoveryAssets(db);
  const started = Date.now();
  let active = 0,
    measured = started,
    busyMs = 0,
    completed = 0,
    reported = 0;
  const busy = (change: number) => {
    const now = Date.now();
    if (active) busyMs += now - measured;
    measured = now;
    active += change;
  };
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
      return 20000;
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
      const advanced = await p.scoped(() => runDex(db, p));
      return advanced ? 10000 : 30000;
    },
    heartbeat: async () => {
      busy(0);
      if (busyMs > reported) {
        const mark = busyMs;
        await recordMinute(db, { busyMs: mark - reported });
        reported = mark;
      }
      await report(busyMs, completed);
      return 10000;
    },
  };
  if (stockConfigured()) {
    jobs.references = async () => {
      await stockStep(db, p);
      return 30000;
    };
    jobs.history = async () => {
      if ((state?.health ?? (await storageHealth(db))).pauseHistory)
        return 60000;
      return Math.max(
        await stockHistoryStep(db, p, signal),
        stockWindow.historyDelay,
      );
    };
  }
  await runSlots(signal, jobs, () => p.blocked);
  busy(0);
  if (busyMs > reported) await recordMinute(db, { busyMs: busyMs - reported });
  await report(busyMs, completed);
  if (p.blocked) throw Error("Provider unavailable");
}
