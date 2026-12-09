import { proof } from "./pool-fixture";
import { describe, it, expect } from "vitest";
import { pairs, usable } from "../src/lib/domain";
import { estimate } from "../src/lib/money";
import { alignHistory } from "../src/lib/history";
import { best } from "../src/lib/portfolio";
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
  it("requires all cost assumptions", () => {
    expect(estimate("4", "1000", "", "0")).toBeNull();
    expect(estimate("4", "1000", "0.3", "2")).toEqual({
      gross: "40",
      costs: "5",
      usd: "35",
      pct: "3.5",
    });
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
  expect(estimate("0.25", "100", "1", "2")).toMatchObject({
    usd: "-2.75",
    pct: "-2.75",
  });
  expect(estimate("1", "0", "0", "0")).toBeNull();
});
