import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import { sessionOf } from "../src/lib/tradfi";
import {
  AlpacaFailure,
  alpacaRead,
  StockWindow,
  stockWindow,
} from "../src/worker/alpaca";
import {
  foldStockBars,
  readStockBars,
  stockBarWindow,
  stockHistoryStep,
} from "../src/worker/stock-history";

vi.mock("../src/worker/alpaca", async (original) => ({
  ...(await original<typeof import("../src/worker/alpaca")>()),
  alpacaRead: vi.fn(),
  hasStockKeys: () => true,
}));
const now = Date.parse("2026-11-27T18:05:00Z");
const sessions = ["2026-10-28", "2026-11-25", "2026-11-27", "2026-11-30"].map(
  (date) =>
    sessionOf({
      date,
      open: "09:30",
      close: date.endsWith("27") ? "13:00" : "16:00",
    }),
);
const calendar = { checked: now, sessions };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  for (const name of [
    "TRADFI_ENABLED",
    "TRADFI_DISPLAY_APPROVED",
    "TRADFI_REDISTRIBUTION_CONFIRMED",
  ])
    vi.stubEnv(name, "true");
  vi.mocked(alpacaRead).mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// Small tagged-query double: no network or application database fallback. The
// durable control map survives another stockHistoryStep call like a restart.
function database() {
  const control = new Map<string, unknown>([
    ["stock-history-calendar", calendar],
  ]);
  const statements: { query: string; values: unknown[] }[] = [];
  const candidates = [
    { symbol: "EXM", instrument: "fixture-instrument", markets: true },
  ];
  const tag = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    statements.push({ query, values });
    if (query.startsWith("select data") && query.includes("id='stock-history'"))
      return control.has("stock-history")
        ? [{ data: control.get("stock-history") }]
        : [];
    if (
      query.startsWith("select data") &&
      query.includes("id='stock-history-calendar'")
    )
      return [{ data: control.get("stock-history-calendar") }];
    if (
      query.includes("select a.symbol,c.data") &&
      !query.includes("select id,data")
    )
      return candidates.map((c) => ({
        ...c,
        history: control.get("stock-history-progress:" + c.instrument),
      }));
    if (query.includes("select id,data"))
      return [...control]
        .filter(([id]) => id.startsWith("stock-history-job:"))
        .map(([id, data]) => ({
          id,
          data,
          valid: (
            data as { members: { instrument: string; symbol: string }[] }
          ).members.every((member) =>
            candidates.some(
              (c) =>
                c.instrument === member.instrument &&
                c.symbol === member.symbol,
            ),
          ),
        }));
    if (query.startsWith("select data"))
      return [...control]
        .filter(([id]) => (values[0] as string[]).includes(id))
        .map(([, data]) => ({ data }));
    if (query.startsWith("insert into") && query.includes("jsonb_each")) {
      const entries = JSON.parse(values[0] as string) as Record<string, object>;
      for (const [id, data] of Object.entries(entries))
        control.set(id, { ...(control.get(id) as object), ...data });
      return [];
    }
    if (
      query.startsWith("insert into") &&
      query.includes("values('stock-history',")
    ) {
      control.set("stock-history", JSON.parse(values[0] as string));
      return [];
    }
    if (query.startsWith("update")) {
      const id = query.includes("where id='stock-history'")
        ? "stock-history"
        : (values[1] as string);
      control.set(id, {
        ...(query.includes("data=data||") ? (control.get(id) as object) : {}),
        ...JSON.parse(values[0] as string),
      });
      return [];
    }
    if (query.startsWith("delete")) {
      control.delete(values[0] as string);
      return [];
    }
    throw Error("Unexpected mock query");
  };
  const db = Object.assign(tag, {
    array: (value: string[]) => value,
    begin: async (fn: (tx: Sql) => unknown) => fn(db as unknown as Sql),
  }) as unknown as Sql;
  return {
    db,
    control,
    statements,
    candidates,
    leader: { verifyLease: vi.fn(async () => {}) },
  };
}

it("keeps genuine source starts, latest hourly closes and gaps around holidays and an early close", () => {
  const bars = [
    { t: "2026-11-27T14:00:00Z", c: 1 }, // Premarket.
    { t: "2026-11-27T14:30:00Z", c: 100 },
    { t: "2026-11-27T15:30:00Z", c: 102 },
    { t: "2026-11-27T15:00:00Z", c: 101 }, // Earlier source arrives later.
    { t: "2026-11-27T17:30:00Z", c: 103 },
    { t: "2026-11-27T18:00:00Z", c: 104 }, // After early close.
    { t: "2026-11-26T15:00:00Z", c: 99 }, // Thanksgiving absent from calendar.
  ];
  const folded = foldStockBars(
    bars,
    "h",
    sessions,
    now - 2 * 86400000,
    now,
    now,
  );
  expect([...folded]).toEqual([
    [
      Date.parse("2026-11-27T14:00:00Z"),
      ["100", Date.parse("2026-11-27T14:30:00Z")],
    ],
    [
      Date.parse("2026-11-27T15:00:00Z"),
      ["102", Date.parse("2026-11-27T15:30:00Z")],
    ],
    [
      Date.parse("2026-11-27T17:00:00Z"),
      ["103", Date.parse("2026-11-27T17:30:00Z")],
    ],
  ]);
  expect(
    foldStockBars(
      bars,
      "h",
      sessions,
      now - 2 * 86400000,
      now,
      Date.parse("2026-11-27T15:45:00Z"),
    ).get(Date.parse("2026-11-27T15:00:00Z")),
  ).toEqual(["101", Date.parse("2026-11-27T15:00:00Z")]);
});

it("reads independent USD bars using the existing chart bucket window without filling holes or reading token samples", async () => {
  const { db, control, statements } = database();
  const bucket = Date.parse("2026-11-27T17:00:00Z");
  control.set(
    `stock-bars-1h:${Math.floor(bucket / 86400000)}:fixture-instrument`,
    {
      [bucket]: ["103", bucket + 1800000],
      [bucket - 3600000]: ["0", bucket - 3600000],
      [bucket + 3600000]: ["104", now + 60000],
    },
  );
  expect(await readStockBars(db, "fixture-instrument", "30d", now)).toEqual(
    new Map([[bucket, { price: "103", at: bucket + 1800000 }]]),
  );
  expect(stockBarWindow("24h", now).step).toBe(300000);
  expect(stockBarWindow("7d", now).start).toBe(
    Math.floor(now / 3600000) * 3600000 - 167 * 3600000,
  );
  expect(
    statements.every(({ values }) =>
      (values[0] as string[]).every((key) => key.startsWith("stock-bars-1h:")),
    ),
  ).toBe(true);
  expect(alpacaRead).not.toHaveBeenCalled();
});

it("persists pagination across steps, advances missing-symbol coverage only on the final page, and avoids historical refetches", async () => {
  const { db, control, leader, statements } = database();
  vi.mocked(alpacaRead).mockImplementation(async (_endpoint, params) =>
    params?.page_token === "continue"
      ? { bars: {}, next_page_token: null }
      : {
          bars: { EXM: [{ t: "2026-11-27T15:30:00Z", c: 102 }] },
          next_page_token: "continue",
        },
  );
  await stockHistoryStep(db, leader);
  expect(alpacaRead).toHaveBeenCalledTimes(2);
  expect(control.has("stock-history-progress:fixture-instrument")).toBe(false);
  expect(
    [...control.keys()].filter((id) => id.startsWith("stock-history-job:")),
  ).toHaveLength(2);
  expect(
    statements.some(({ query }) => query.includes("distinct on (k)")),
  ).toBe(true);
  vi.advanceTimersByTime(251);
  await stockHistoryStep(db, leader);
  expect(
    vi
      .mocked(alpacaRead)
      .mock.calls.slice(2)
      .every(([, p]) => p?.page_token === "continue"),
  ).toBe(true);
  expect(control.get("stock-history-progress:fixture-instrument")).toEqual({
    h: Math.floor(now / 3600000) * 3600000,
    f: Math.floor(now / 300000) * 300000,
  });
  expect(
    [...control.keys()].filter((id) => id.startsWith("stock-history-job:")),
  ).toHaveLength(0);
  vi.advanceTimersByTime(251);
  await stockHistoryStep(db, leader);
  expect(alpacaRead).toHaveBeenCalledTimes(4);
  for (const [, params] of vi.mocked(alpacaRead).mock.calls)
    expect(params).toMatchObject({
      adjustment: "raw",
      currency: "USD",
      feed: "iex",
      limit: "10000",
    });
  expect(leader.verifyLease).toHaveBeenCalled();
});

it("persists Retry-After and authentication backoff without leaking raw errors or restarting completed pages", async () => {
  const { db, control, leader } = database();
  vi.mocked(alpacaRead).mockRejectedValue(
    new AlpacaFailure("bars", "HTTP", 429, 600000),
  );
  await stockHistoryStep(db, leader);
  const saved = [...control.entries()].filter(([id]) =>
    id.startsWith("stock-history-job:"),
  );
  expect(saved).toHaveLength(2);
  for (const [, data] of saved)
    expect(data).toMatchObject({ next: now + 600000, failures: 1 });
  vi.advanceTimersByTime(30001);
  await stockHistoryStep(db, leader);
  expect(alpacaRead).toHaveBeenCalledTimes(2);
  expect(JSON.stringify([...control])).not.toContain("HTTP");
  vi.advanceTimersByTime(570001);
  vi.mocked(alpacaRead).mockRejectedValue(
    new AlpacaFailure("bars", "HTTP", 403),
  );
  await stockHistoryStep(db, leader);
  for (const [, data] of [...control].filter(([id]) =>
    id.startsWith("stock-history-job:"),
  ))
    expect((data as { next: number }).next).toBeGreaterThanOrEqual(
      Date.now() + 1800000,
    );
});

it("invalidates an in-progress pagination token if the verified stock mapping disappears", async () => {
  const { db, control, candidates, leader } = database();
  vi.mocked(alpacaRead).mockResolvedValue({
    bars: {},
    next_page_token: "continue",
  });
  await stockHistoryStep(db, leader);
  candidates.length = 0;
  vi.advanceTimersByTime(251);
  await stockHistoryStep(db, leader);
  expect(alpacaRead).toHaveBeenCalledTimes(2);
  expect(
    [...control.keys()].some((id) => id.startsWith("stock-history-job:")),
  ).toBe(false);
  expect(control.has("stock-history-progress:fixture-instrument")).toBe(false);
});

it("resumes a large live batch past page 64, amortizes planning and drains on abort", async () => {
  const { db, control, candidates, leader, statements } = database();
  const controller = new AbortController();
  const id = "stock-history-job:0";
  for (let i = 1; i < 485; i++)
    candidates.push({ instrument: "id" + i, symbol: "S" + i, markets: true });
  for (const c of candidates)
    control.set("stock-history-progress:" + c.instrument, { f: now });
  control.set(id, {
    range: "h",
    start: now - 30 * 86400000,
    end: now,
    members: candidates,
    pages: 64,
    page: "p64",
    next: now,
    failures: 0,
  });
  let n = 64;
  vi.mocked(alpacaRead).mockImplementation(async (_endpoint, params) => {
    expect(params?.page_token).toBe("p" + n);
    if (++n === 72) controller.abort();
    return {
      bars: { EXM: [{ t: "2026-11-27T15:30:00Z", c: 102 }] },
      next_page_token: "p" + n,
    };
  });
  await stockHistoryStep(db, leader, controller.signal);
  expect(control.get(id)).toMatchObject({
    page: "p70",
    pages: 70,
    failures: 0,
  });
  expect(
    statements.filter(
      (s) =>
        s.query.includes("select a.symbol,c.data") &&
        !s.query.includes("select id,data"),
    ),
  ).toHaveLength(1);
  vi.advanceTimersByTime(251);
  await stockHistoryStep(db, leader, controller.signal);
  expect(control.get(id)).toMatchObject({
    page: "p72",
    pages: 72,
    failures: 0,
  });
  expect(alpacaRead).toHaveBeenCalledTimes(8);
  expect(control.get("stock-history-progress:fixture-instrument")).toEqual({
    f: now,
  });
});

it("rejects a pagination cycle across steps without advancing the cursor", async () => {
  const { db, control, leader } = database();
  vi.mocked(alpacaRead).mockImplementation(async (_endpoint, p) => ({
    bars: {},
    next_page_token: p?.page_token === "a" ? "b" : "a",
  }));
  for (let n = 0; n < 3; n++) {
    await stockHistoryStep(db, leader);
    vi.advanceTimersByTime(251);
  }
  expect(control.get("stock-history-job:0")).toMatchObject({
    page: "b",
    pages: 2,
    failures: 1,
  });
  expect(control.has("stock-history-progress:fixture-instrument")).toBe(false);
});

it("waits for occupied retry slots instead of replanning pending groups every 250ms", async () => {
  const { db, candidates, control, leader, statements } = database();
  for (let i = 0; i < 4; i++) {
    const member = { instrument: "retry-" + i, symbol: "R" + i, markets: true };
    candidates.push(member);
    control.set("stock-history-job:" + i, {
      range: "h",
      start: now - 86400000,
      end: now,
      members: [member],
      pages: 1,
      next: now + 120000,
      failures: 1,
    });
  }
  expect(await stockHistoryStep(db, leader)).toBe(120000);
  expect(alpacaRead).not.toHaveBeenCalled();
  expect(control.get("stock-history")).toMatchObject({ next: now + 120000 });
  expect(statements.some((s) => s.query.includes("with occupied"))).toBe(false);
});

it("uses available history starts without counting local throttling as failure and reserves current capacity", async () => {
  const { db, control, candidates, leader, statements } = database();
  const controller = new AbortController();
  const window = new StockWindow();
  vi.spyOn(stockWindow, "waitMs").mockImplementation((endpoint, at) =>
    window.waitMs(endpoint, at),
  );
  for (let i = 1; i < 667; i++)
    candidates.push({
      instrument: "id" + i,
      symbol: "S" + i,
      markets: i < 182,
    });
  // Four disjoint hourly cursors, each with more than a minute of work.
  for (const [i, c] of candidates.entries()) {
    control.set("stock-history-progress:" + c.instrument, {
      f: now,
      h: now - (29 * 24 - (i % 2)) * 3600000,
    });
  }
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  let peak = 0,
    active = 0;
  leader.verifyLease.mockImplementation(async () => {
    await pause(120);
  });
  vi.mocked(alpacaRead).mockImplementation(async (name, params) => {
    const start = Date.now();
    window.reserve(name, start);
    peak = Math.max(peak, ++active);
    await pause(705);
    active--;
    window.finish(name, start);
    const symbol = params!.symbols.split(",")[0];
    return {
      bars: { [symbol]: [{ t: "2026-11-27T15:30:00Z", c: 102 }] },
      next_page_token: "p" + (Number(params?.page_token?.slice(1) ?? 0) + 1),
    };
  });
  const run = async () => {
    while (!controller.signal.aborted) {
      const delay = await stockHistoryStep(db, leader, controller.signal);
      if (!controller.signal.aborted) await pause(delay);
    }
  };
  const loop = run();
  await vi.advanceTimersByTimeAsync(59999);
  controller.abort();
  expect(peak).toBe(4);
  expect(window.stats().calls.bars).toBe(185);
  expect(alpacaRead).toHaveBeenCalledTimes(185);
  expect(leader.verifyLease.mock.calls.length).toBeLessThan(90);
  for (let i = 0; i < 5; i++) {
    window.reserve("snapshots", Date.now());
    window.finish("snapshots", Date.now());
  }
  expect(() => window.reserve("snapshots", Date.now())).toThrow("rate limited");
  const count = statements.length;
  expect(await stockHistoryStep(db, leader)).toBeGreaterThan(0);
  expect(statements).toHaveLength(count);
  await vi.advanceTimersByTimeAsync(62000);
  await loop;
  const jobs = [...control.entries()]
    .filter(([id]) => id.startsWith("stock-history-job:"))
    .map(([, value]) => value as { pages: number; failures: number });
  expect(jobs).toHaveLength(4);
  expect(jobs.reduce((sum, j) => sum + j.pages, 0)).toBe(185);
  expect(jobs.every((j) => j.failures === 0)).toBe(true);
});
