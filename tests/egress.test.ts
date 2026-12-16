import { afterEach, expect, it, vi } from "vitest";
import postgres from "postgres";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import {
  backgroundDelay,
  workerAllowance,
  createMeter,
  egressPolicy,
  egressStatus,
} from "../src/db/egress";
import { claimGate } from "../src/worker/live";
import { claimDue } from "../src/worker/queue";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("uses conservative application limits with no operator settings", () => {
  expect(egressPolicy(0, 10, 31, false).status).toBe("protective");
  expect(egressPolicy(2e9, 15, 30).status).toBe("reduced");
  expect(egressPolicy(4.75e9, 31, 31).status).toBe("protective");
  expect(workerAllowance(0, 0, 0)).toBe(3450000);
  expect(workerAllowance(2e6, 0, 0)).toBe(2500000);
  expect(workerAllowance(5e6, 0, 0)).toBe(0);
  expect(workerAllowance(0, 108e6, 0)).toBe(0);
  expect(workerAllowance(0, 0, 3.35e9)).toBe(0);
  expect(32 * 24 * 4500000 * 1.15).toBeLessThan(4e9);
});
it("shares empty queue probes across four slots without suppressing actual work", async () => {
  vi.useFakeTimers();
  const claim = vi.fn<typeof claimDue>().mockResolvedValue(undefined);
  const next = claimGate(claim);
  const db = {} as postgres.Sql;
  await Promise.all(Array.from({ length: 4 }, () => next(db)));
  expect(claim).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(4500);
  claim.mockResolvedValue({ id: "fixture" });
  await Promise.all(Array.from({ length: 4 }, () => next(db)));
  expect(claim).toHaveBeenCalledTimes(5);
});
it("meters real driver results, merges role counters, retries failed flushes and restores pacing on restart", async () => {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  const url = "postgres://postgres@" + server.getServerConn() + "/postgres";
  const meter = createMeter("web");
  const db = postgres(url, { max: 1, prepare: false, ...meter.options });
  try {
    meter.activate(db);
    const rows = await db`select repeat('x',12000) payload,42 v`;
    expect(rows[0].v).toBe(42);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await meter.flush();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
    expect(backgroundDelay()).toBe(300000);
    await db`create schema rwabit`;
    await db`create table rwabit.control(id text primary key,data jsonb,at timestamptz default now())`;
    await db`insert into rwabit.control(id,data) values ('egress:v2:previous','{"used":12345}'::jsonb),('egress:2026-11','54'::jsonb)`;
    await meter.flush();
    const first = await egressStatus(db);
    expect(first.web.bytes).toBeGreaterThan(12000);
    expect(first.web.today).toBe(first.web.bytes);
    expect(first.used).toEqual(12399 + first.web.bytes);
    expect(first.worker.bytes).toBe(0);
    expect(first.status).toBe("protective");
    expect(first.legacy).toBe(12399);
    const worker = createMeter("worker");
    worker.activate(db);
    worker.options.debug(0, "", []);
    worker.options.transform.row.from({
      at: new Date(),
      data: { leg: "x".repeat(90000) },
    });
    await Promise.all([worker.flush(), meter.flush()]);
    const after = await egressStatus(db);
    expect(after.web.bytes).toBeGreaterThan(first.web.bytes);
    expect(after.worker.statements).toBe(1);
    expect(after.used).toBe(12399 + after.web.bytes + after.worker.bytes);
    expect(worker.delay()).toBeGreaterThan(0);
    const restarted = createMeter("worker");
    restarted.activate(db);
    await restarted.flush();
    expect(restarted.delay()).toBeGreaterThan(0);
    const now = Date.now();
    const day = 86400000;
    const later = await egressStatus(db, now + 600000);
    expect(later.daily).toBeGreaterThan(0);
    expect((await egressStatus(db, now + 28 * day)).used).toBeGreaterThan(0);
    const rolled = await egressStatus(db, now + 32 * day);
    expect(rolled.used).toBe(0);
    expect(rolled.coverage).toBe("rolling");
    expect(rolled.status).toBe("normal");
    expect(rolled.workerBytesPerHour).toBe(3450000);
  } finally {
    await db.end();
    await server.stop();
    await pg.close();
  }
});
