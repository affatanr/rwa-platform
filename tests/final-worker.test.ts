import { expect, it } from "vitest";
import { runSlots } from "../src/worker/live";
import { stockDirectory, stockIndex } from "../src/worker/stock";
import { StockWindow, symbolBatches } from "../src/worker/alpaca";
import { poolRetryMs } from "../src/worker/dex";
import { sortRows } from "../src/db/stock";
import type { StockRow } from "../src/lib/stock";
import type { Asset } from "../src/lib/model";

it("allows current feeds to finish during blocked backfill and drains outstanding work at shutdown", async () => {
  const events: string[] = [],
    stop = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const result = runSlots(
    stop.signal,
    {
      history: async () => {
        await gate;
        events.push("drained");
        return 1;
      },
      dex: async () => {
        events.push("dex");
        return 60000;
      },
      refs: async () => {
        events.push("refs");
        return 60000;
      },
      scan: async () => {
        events.push("scan");
        stop.abort();
        return 0;
      },
    },
    () => false,
  );
  await Promise.resolve();
  expect(events).toEqual(["dex", "refs", "scan"]);
  release();
  await result;
  expect(events.at(-1)).toBe("drained");
});
it("limits backfill to 185 of 200 starts with five current slots and respects observed remaining", () => {
  const w = new StockWindow(),
    now = Date.now();
  for (let i = 0; i < 185; i++) {
    w.reserve("bars", now);
    w.finish("bars", now);
  }
  expect(() => w.reserve("bars", now)).toThrow("rate limited");
  for (let i = 0; i < 5; i++) {
    w.reserve("snapshots", now);
    w.finish("snapshots", now);
  }
  expect(() => w.reserve("snapshots", now)).toThrow();
  w.reserve("snapshots", now + 60000);
  w.observe(
    new Headers({
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(Math.ceil(now / 1000) + 75),
    }),
    now + 60000,
  );
  expect(() => w.reserve("snapshots", now + 62000)).toThrow();
  expect(() => w.reserve("snapshots", now + 80000)).not.toThrow();
});
it("deduplicates symbols and bounds the encoded request size and rejected pool retry frequency", () => {
  const symbols = Array.from({ length: 1400 }, (_, i) => "EXAMPLE" + i);
  const groups = symbolBatches([...symbols, ...symbols]);
  expect(groups.flat()).toEqual(symbols);
  expect(
    groups.every(
      (g) => g.length <= 678 && encodeURIComponent(g.join(",")).length <= 7500,
    ),
  ).toBe(true);
  expect(poolRetryMs(0)).toBe(900000);
  expect(poolRetryMs(5)).toBe(7 * 86400000);
});
it("requires unique exact directory evidence when an Alpaca company lacks a share class", () => {
  const a = {
    id: "test",
    name: "Example",
    symbol: "EX",
    listing: { exchange: "N", security: "Example Corp Class A Common Stock" },
  } as Asset;
  const i = {
    id: "ref",
    symbol: "EX",
    name: "Example Corp",
    exchange: "NYSE",
    status: "active",
    class: "us_equity",
  };
  expect(stockIndex([i])(a)?.id).toBe("ref");
  const filtered = stockDirectory(
    [i, { ...i, symbol: "EXB", name: "Example Corp Class B" }],
    new Set(["EX"]),
  );
  expect(stockIndex(filtered)(a)).toBeUndefined();
  for (const roster of [
    [i, i],
    [i, { ...i, symbol: "EXB", name: "Example Class B" }],
    [{ ...i, name: "Example Class B" }],
    [{ ...i, exchange: "NASDAQ" }],
  ])
    expect(stockIndex(roster)(a)).toBeUndefined();
});
it("orders signed decimals globally, keeps ties deterministic and unavailable values last on both sides", () => {
  const input = [
    null,
    "-15",
    "1",
    "8",
    "-8",
    "15",
    "-1",
    ...Array(28).fill("3"),
  ].map((premium, i) => ({ id: String(i), premium }) as StockRow);
  const order = (dir: string) =>
    sortRows([...input], new URLSearchParams({ sort: "spread", dir }));
  expect(
    order("desc")
      .slice(0, 2)
      .map((r) => r.premium),
  ).toEqual(["15", "8"]);
  expect(
    order("asc")
      .slice(0, 3)
      .map((r) => r.premium),
  ).toEqual(["-15", "-8", "-1"]);
  for (const dir of ["asc", "desc"]) {
    expect(order(dir).slice(25).at(-1)?.premium).toBeNull();
    expect(
      order(dir)
        .filter((r) => r.premium === "3")
        .map((r) => r.id),
    ).toEqual(
      order(dir)
        .filter((r) => r.premium === "3")
        .map((r) => r.id)
        .sort(),
    );
  }
});
