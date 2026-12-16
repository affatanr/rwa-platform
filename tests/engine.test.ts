import { proof } from "./pool-fixture";
import { describe, it, expect } from "vitest";
import { pairs, usable } from "../src/lib/domain";
import { alignHistory } from "../src/lib/history";
import { best } from "../src/lib/portfolio";
import {
  forecast,
  fitCapacity,
  targets,
  evidenceCadence,
} from "../src/worker/schedule";
import { allowed } from "../src/worker/budget";
import { storageMode } from "../src/db/maintenance";
import { legsOf, tokensOf } from "../src/worker/normalize";
import type { Leg, Asset } from "../src/lib/model";
const at = new Date().toISOString();
export const a: Asset = {
  id: "stock",
  name: "Test stock",
  symbol: "TEST",
  image: null,
  price: null,
  cap: null,
  volume: null,
  change: null,
  source: at,
};
const l: Leg = {
  id: "a",
  asset: a.id,
  coin: "coin",
  issuer: "issuer",
  mint: "mint",
  venue: "one",
  kind: "CEX",
  name: "One",
  quote: "USDC",
  quoteId: "usd-coin",
  nativePrice: "100",
  family: "one",
  symbol: "TEST",
  price: "100",
  up: "40",
  down: "10",
  volume: null,
  at,
  fetched: at,
  observed: at,
  interval: 120,
  flag: false,
  logo: null,
  url: null,
};
const h = {
  ...l,
  id: "b",
  venue: "two",
  family: "two",
  nativePrice: "104",
  price: "104",
  down: "21",
};
describe("indicative comparisons", () => {
  it("uses precise last prices and weaker directional depth", () => {
    const [p] = pairs(a, [l, h], false);
    expect(p.spread).toBe("4");
    expect(p.depth).toBe("21");
    expect(p.volume).toBeNull();
  });
  it("requires distinct venues and exact identity", () => {
    expect(
      pairs(a, [l, { ...h, venue: l.venue, family: l.family }], false),
    ).toHaveLength(0);
    expect(pairs(a, [l, { ...h, mint: "other" }], false)).toHaveLength(0);
  });
  it("rejects stale, skewed, anomalous and future trades", () => {
    for (const delta of [-1000000, 50000])
      expect(
        usable({ ...l, at: new Date(Date.now() + delta).toISOString() }),
      ).toBe(false);
    expect(pairs(a, [l, { ...h, flag: true }], false)).toHaveLength(0);
    expect(
      pairs(
        a,
        [l, { ...h, at: new Date(Date.now() - 400000).toISOString() }],
        false,
      ),
    ).toHaveLength(0);
  });
  it("normalizes only evidenced issuer units", () => {
    const unit = {
      shares: "1",
      source: "https://issuer.example/terms",
      effective: "2020-01-01",
      expires: new Date(Date.now() + 86400000).toISOString(),
      rights: "common",
    };
    const [r] = pairs(
      a,
      [
        { ...l, unit },
        {
          ...h,
          unit: { ...unit, shares: "2" },
          issuer: "two",
          coin: "other-token",
          mint: "other",
          venue: l.venue,
          family: l.family,
        },
      ],
      false,
    );
    expect(r.mode).toBe("issuer");
    expect(r.low.id).toBe("b");
  });
  it("breaks direction on reversal and keeps signed history", () => {
    const [p] = pairs(a, [l, h], false);
    expect(
      pairs(a, [l, { ...h, price: "95", nativePrice: "95" }], false)[0].id,
    ).not.toBe(p.id);
    expect(
      alignHistory(
        p,
        [
          { market: "a", time: 1000, price: "100" },
          { market: "b", time: 1001, price: "95" },
        ],
        15000,
      )[0].spread,
    ).toBe(-5);
  });
  it("does not fill missing legs", () => {
    const [p] = pairs(a, [l, h], false);
    expect(
      alignHistory(p, [{ market: "a", time: 1000, price: "100" }], 15000)[0]
        .spread,
    ).toBeNull();
  });
  it("values only the held mint at its highest eligible price", () =>
    expect(best("mint", [h, { ...l, price: "1000", mint: "other" }])).toEqual(
      h,
    ));
});
it("bounds spending and storage", () => {
  expect(allowed(500000, 449999)).toBe(true);
  expect(allowed(500000, 450000)).toBe(false);
  expect(allowed(40000, 0)).toBe(false);
  expect([249e6, 250e6, 350e6, 400e6].map(storageMode)).toEqual([
    "normal",
    "warn",
    "compact",
    "pause-history",
  ]);
  expect(() => storageMode(NaN)).toThrow();
});
it("requires verified stock metadata and case-sensitive DEX base", () => {
  const mint = "So11111111111111111111111111111111111111112";
  const t = tokensOf(
    {
      id: "s",
      asset_type: "stock",
      tokens: [
        {
          id: "c",
          symbol: "C",
          name: "C xStock",
          platforms: { solana: mint },
          issuer_details: { id: "xstocks-ecosystem", name: "Issuer" },
        },
      ],
    },
    "s",
  );
  const raw = {
    coin_id: "c",
    base: mint,
    target: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    target_coin_id: "usd-coin",
    last: 10,
    market: { identifier: "dx", name: "DEX" },
    last_traded_at: at,
    converted_last: { usd: 10 },
    is_stale: false,
    is_anomaly: false,
    trade_url: "https://untrusted.example/market",
  };
  expect(
    legsOf([raw], "s", t, { dx: { kind: "DEX" } }, at, 120, undefined, [
      proof("s", t[0], "dx", raw.target, at),
    ])[0].url,
  ).toBeNull();
  expect(
    legsOf(
      [{ ...raw, base: mint.toLowerCase() }],
      "s",
      t,
      { dx: { kind: "DEX" } },
      at,
      120,
    ),
  ).toEqual([]);
});

it("aligns neighboring bucket closes only once, records actual timestamps, and leaves gaps", () => {
  const [route] = pairs(a, [l, h], false);
  const points = alignHistory(
    route,
    [
      { market: "a", time: 59000, price: "105" },
      { market: "a", time: 58000, price: "100" },
      { market: "b", time: 61000, price: "105" },
      { market: "a", time: 600000, price: "108" },
    ],
    60000,
  );
  expect(points[0]).toMatchObject({
    low: 105,
    high: 105,
    spread: 0,
    lowTime: 59000,
    highTime: 61000,
  });
  expect(points[1]).toMatchObject({ low: null, high: null, spread: null });
  expect(points[2].spread).toBeNull();
});

it("reserves fixed tier cadences before spending the remaining budget on COLD", () => {
  const run = (counts: number[], costs: number[], pressure = false) =>
    forecast(counts, costs, 0, 500000, 0, 30 * 86400000, 0, 0, pressure);
  const target = run([1, 1, 100, 200, 500], [1, 1, 1, 1, 1]);
  expect(target.intervals.slice(0, 2)).toEqual([120, 180]);
  expect(target.intervals.slice(3)).toEqual(targets.slice(3));
  expect(target.overloadReasons).toEqual([]);
  const expensive = run([1, 1, 100, 200, 500], [1, 1, 3, 1, 1]);
  expect(expensive.coldSeconds).toBeGreaterThan(target.coldSeconds!);
  const batched = run([1, 1, 100, 200, 500], [1, 1, 0.1, 1, 1]);
  expect(batched.coldSeconds).toBeLessThan(target.coldSeconds!);
  for (const overloaded of [
    run([5, 15, 100, 200, 500], [1, 1, 1, 1, 1]),
    run([1, 1, 100, 200, 500], [1, 1, 1, 1, 1], true),
  ]) {
    expect(overloaded.intervals.slice(3)).toEqual(targets.slice(3));
    expect(overloaded.intervals[0]).toBeGreaterThan(120);
    expect(overloaded.overloadReasons.length).toBeGreaterThan(0);
    expect(overloaded.forecastTotal).toBeLessThanOrEqual(450000);
  }
});

it("fits serial processing capacity without proportionally postponing fixed background work", () => {
  const plan = forecast(
    [5, 15, 90, 200, 500],
    [0.1, 0.1, 0.1, 1, 1],
    0,
    500000,
    0,
    30 * 86400000,
    0,
    0,
  );
  const limited = fitCapacity(plan, 4, true);
  expect(limited.intervals.slice(3)).toEqual([21600, 1209600]);
  expect(limited.intervals[0]).toBeGreaterThan(plan.intervals[0]);
  expect(limited.reason).toContain("measured worker capacity");
  expect(
    limited.counts.reduce(
      (n, count, i) => n + (count * 60) / limited.intervals[i],
      0,
    ),
  ).toBeLessThanOrEqual(3);
  const impossible = fitCapacity(plan, 0.01, true);
  expect(impossible.reason).toContain("Fixed background targets");
  const unaffordable = forecast(
    [0, 0, 0, 100000, 0],
    [1, 1, 1, 1, 1],
    0,
    500000,
    0,
    30 * 86400000,
    0,
    0,
  );
  expect(unaffordable.regular).toBe(0);
  expect(unaffordable.reason).toContain("Fixed background targets");
  expect(unaffordable.intervals.slice(3)).toEqual([21600, 1209600]);
});

it("fits measured backfill processing share once while retaining fixed background targets", () => {
  const plan = forecast(
    [1, 1, 100, 20, 50],
    [0.1, 0.1, 0.1, 1, 1],
    0,
    500000,
    0,
    30 * 86400000,
    0,
    0,
  );
  const limited = fitCapacity(plan, 10, true, 0.5);
  expect(limited.intervals.slice(3)).toEqual([21600, 1209600]);
  const demand = limited.counts.reduce(
    (n, count, i) => n + (count * 60) / limited.intervals[i],
    0,
  );
  expect(demand).toBeLessThanOrEqual(5);
  expect(demand).toBeGreaterThan(4);
});

it("paces verified tier populations under egress pressure without spending the savings on other tiers", () => {
  const counts = [2, 5, 38, 85, 548];
  const costs = [1, 1, 1.0888111888111889, 1, 1];
  const run = (mode: Parameters<typeof forecast>[9]) =>
    forecast(counts, costs, 0, 500000, 0, 31 * 86400000, 0, 0, false, mode);
  const normal = run("normal"),
    reduced = run("reduced"),
    protective = run("protective");
  expect(normal.intervals).toEqual([120, 180, 401, 21600, 1209600]);
  expect(reduced.intervals).toEqual([120, 210, 405, 32400, 1209600]);
  expect(protective.intervals).toEqual([150, 240, 420, 43200, 1209600]);
  expect(protective.regularForecast).toBeLessThan(reduced.regularForecast);
  expect(reduced.regularForecast).toBeLessThan(normal.regularForecast);
  expect(normal.forecastTotal).toBeLessThanOrEqual(450000);
  expect(fitCapacity(protective, 3, false).intervals.slice(3)).toEqual([
    43200, 1209600,
  ]);
  expect(evidenceCadence(0, 150)).toBe(150);
  expect(evidenceCadence(1, 240)).toBe(150);
  expect(evidenceCadence(2, 1500)).toBe(220);
  expect(evidenceCadence(2, 120)).toBe(120);
});
