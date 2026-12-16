import { proof } from "./pool-fixture";
import { afterEach, expect, it, vi } from "vitest";
import {
  listing,
  eligibleProduct,
  listedThrough,
} from "../src/worker/eligibility";
import { quoteIdentity, venueFamily } from "../src/worker/quotes";
import {
  assign,
  billingPeriod,
  forecast,
  periodCap,
  targets,
  type Candidate,
} from "../src/worker/schedule";
import { lowVolume } from "../src/lib/quality";
import { observation } from "../src/worker/ranking";
import { legsOf } from "../src/worker/normalize";
import { pairs } from "../src/lib/domain";
import type { Asset } from "../src/lib/model";
afterEach(() => vi.unstubAllEnvs());
const now = Date.parse("2026-12-03T14:00:00Z"),
  time = new Date(now).toISOString();
const mint = "So11111111111111111111111111111111111111112";
const token = {
  id: "nvidia-xstock",
  mint,
  symbol: "NVDAx",
  issuer: "xstocks-ecosystem",
  issuerName: "xStocks",
};
const asset: Asset = {
  id: "nvidia",
  name: "NVIDIA",
  symbol: "NVDA",
  cap: null,
  price: null,
  volume: null,
  source: null,
  image: null,
  change: null,
};
const raw = {
  base: "NVDAX",
  target: "USDT",
  target_coin_id: "tether",
  coin_id: token.id,
  market: { identifier: "spot", name: "spot" },
  last: "100",
  converted_last: { usd: 100 },
  converted_volume: { usd: 10 },
  last_traded_at: time,
  is_stale: false,
  is_anomaly: false,
};
function legs(overrides: Record<string, unknown> = {}) {
  return legsOf(
    [{ ...raw, ...overrides }],
    asset.id,
    [token],
    { spot: { kind: "CEX" } },
    time,
    120,
  );
}
it("matches listing identity and share class, excluding private, expired and unknown instruments", () => {
  expect(listing("nvidia", "NVIDIA", "NVDA", now)).toBeTruthy();
  expect(listing("anthropic", "Anthropic", "ANT", now)).toBeTruthy();
  expect(listing("spacex", "SpaceX", "SPCX", now)).toBeTruthy();
  expect(listing("spacex-pre-ipo", "SpaceX (Pre-IPO)", "SPCX", now)).toBeNull();
  expect(listing("fake", "Other company", "NVDA", now)).toBeNull();
  expect(
    listing("alphabet-class-c", "Alphabet Class C", "GOOGL", now),
  ).toBeNull();
  expect(listing("nvidia", "NVIDIA", "NVDA", listedThrough)).toBeNull();
  expect(
    eligibleProduct("xstocks-ecosystem", "nvidia-pre-ipo", "NVIDIA xStock"),
  ).toBe(false);
  expect(eligibleProduct("unknown", "nvidia", "NVIDIA")).toBe(false);
});
it("requires independently identified quote, base orientation, exact DEX mint and distinct venue family", () => {
  expect(quoteIdentity("CEX", "USDT", "usd-coin")).toBeNull();
  expect(quoteIdentity("CEX", "USDT", null)).toBeNull();
  expect(quoteIdentity("CEX", "USD", null)).toBeNull();
  expect(quoteIdentity("DEX", mint, "wrapped-solana")).toBeNull();
  expect(quoteIdentity("DEX", mint.toUpperCase(), "wrapped-solana")).toBeNull();
  expect(legs({ base: "USDT", target: "NVDAX" })).toEqual([]);
  expect(legs({ last: 0 })).toEqual([]);
  const [a] = legs();
  const b = {
    ...a,
    id: "b",
    venue: "another",
    family: "another",
    nativePrice: "110",
    price: "105",
  };
  expect(pairs(asset, [a, b], false, now)[0].spread).toBe("10");
  expect(pairs(asset, [a, { ...b, quoteId: "usd-coin" }], false, now)).toEqual(
    [],
  );
  expect(pairs(asset, [a, { ...b, family: a.family }], false, now)).toEqual([]);
  expect(venueFamily("meteora-damm-v2")).toBe(venueFamily("meteora"));
  expect(
    pairs(asset, [a, { ...b, nativePrice: "1000000" }], false, now),
  ).toEqual([]);
});
it("distinguishes known low market volume from unknown and from exactly $2,000", () => {
  expect(lowVolume(null, "2000")).toBe(false);
  expect(lowVolume(undefined, null)).toBe(false);
  expect(lowVolume("NaN", "-1")).toBe(false);
  expect(lowVolume("1999.99", null)).toBe(true);
  expect(lowVolume("0", "900000")).toBe(true);
  const [a] = legs(),
    b = { ...a, id: "b", family: "other", venue: "other", nativePrice: "103" };
  const routes = pairs(asset, [a, b], false, now);
  expect(observation([a, b], routes, now, 2).spread).toBe(3);
  vi.stubEnv("RWABIT_PRIORITY_MIN_VOLUME_USD", "2000");
  const observed = observation([a, b], routes, now, 2);
  expect(observed.spread).toBeNull();
  expect(observed.routes).toBe(1);
});
const candidates = (n: number): Candidate[] =>
  Array.from({ length: n }, (_, i) => ({
    id: "asset-" + i,
    tier: 4,
    markets: 2,
    routes: 1,
    spread: n - i,
    validUntil: now + 1,
  }));
it("ranks gross spread, caps only priority tiers, distinguishes no markets, and promotes on new evidence", () => {
  const rows = candidates(101),
    m = assign(rows, now);
  expect(Array.from(m.values()).filter((t) => t === 0)).toHaveLength(5);
  expect(Array.from(m.values()).filter((t) => t === 1)).toHaveLength(15);
  expect(Array.from(m.values()).filter((t) => t === 2)).toHaveLength(81);
  expect(m.get(rows[0].id)).toBe(0);
  rows[0].validUntil = now - 1;
  expect(assign(rows, now).get(rows[0].id)).toBe(2);
  rows[95].spread = 150;
  expect(assign(rows, now).get(rows[95].id)).toBe(0);
  rows[95].routes = 0;
  expect(assign(rows, now).get(rows[95].id)).toBe(3);
  rows[95].markets = 0;
  expect(assign(rows, now).get(rows[95].id)).toBe(4);
  expect(targets[4]).toBe(1209600);
});
it.each([30, 31])(
  "adapts cold to coverage, page costs and remaining billing time for %i-day periods",
  (days) => {
    const end = days * 86400000;
    const plan = (n: number, cost: number, elapsed = 0, used = 0) =>
      forecast(
        [5, 15, n, 113, 737],
        [1, 1, cost, 1, 1],
        used,
        500000,
        0,
        end,
        elapsed,
        0,
      );
    const p = plan(69, 1);
    expect(p.forecastTotal).toBeLessThanOrEqual(450000);
    expect(plan(110, 1).coldSeconds!).toBeGreaterThan(p.coldSeconds!);
    expect(plan(40, 1).coldSeconds!).toBeLessThan(p.coldSeconds!);
    expect(plan(69, 2).coldSeconds!).toBeGreaterThan(p.coldSeconds!);
    expect(plan(69, 1, end / 2, 150000).seconds).toBe(end / 2000);
    expect(plan(69, 1, end / 2, 449999).regular).toBe(0);
    expect(periodCap(600000)).toBe(450000);
    expect(periodCap(400000)).toBe(350000);
  },
);
it("requires actual current billing boundaries and closes at reset", () => {
  vi.stubEnv("COINGECKO_PERIOD_START", "2026-11-18T06:00:00Z");
  vi.stubEnv("COINGECKO_PERIOD_END", "2026-12-18T06:00:00Z");
  expect(billingPeriod(now).start).toBe(Date.parse("2026-11-18T06:00:00Z"));
  expect(() => billingPeriod(Date.parse("2026-12-18T06:00:00Z"))).toThrow();
});
it.each([
  ["CEX", "CEX"],
  ["CEX", "DEX"],
  ["DEX", "CEX"],
  ["DEX", "DEX"],
] as const)(
  "normalizes and ranks independent spot markets from %s to %s",
  (cheap, expensive) => {
    const targetMint = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const rows = [cheap, expensive].map((kind, i) => ({
      ...raw,
      last: 100 + i,
      market: { identifier: "v" + i, name: kind + i },
      base: kind === "DEX" ? mint : raw.base,
      target: kind === "DEX" ? targetMint : "USDT",
    }));
    const accepted = legsOf(
      rows,
      asset.id,
      [token],
      { v0: { kind: cheap }, v1: { kind: expensive } },
      time,
      120,
      undefined,
      [cheap, expensive].flatMap((k, i) =>
        k === "DEX" ? [proof(asset.id, token, "v" + i, targetMint, time)] : [],
      ),
    );
    const [route] = pairs(asset, accepted, false, now);
    expect([route.mode, route.low.kind, route.high.kind, route.spread]).toEqual(
      ["exchange", cheap, expensive, "1"],
    );
    const issuerFacility = {
      ...rows[0],
      market: { identifier: "ondo_global_markets", name: "Issuer" },
    };
    expect(
      legsOf(
        [issuerFacility],
        asset.id,
        [token],
        { ondo_global_markets: { kind: "CEX" } },
        time,
        120,
      ),
    ).toHaveLength(0);
  },
);
it("fits recurring demand to measured capacity while keeping guaranteed discovery and background turns", async () => {
  const { fitCapacity } = await import("../src/worker/schedule");
  const counts = [5, 15, 42, 98, 121],
    start = Date.now(),
    plan = forecast(
      counts,
      [1, 1, 1, 1, 1],
      0,
      500000,
      start,
      start + 86400000,
      start,
      0,
    );
  const limited = fitCapacity(plan, 5.4, true);
  const demand = limited.intervals.reduce(
    (n, v, i) => n + (counts[i] * 60) / v,
    0,
  );
  expect(demand).toBeLessThanOrEqual((5.4 * 7) / 8);
  expect(limited.regularForecast).toBeLessThanOrEqual(plan.regularForecast);
  expect(fitCapacity(plan, 100, true)).toBe(plan);
});

it("requires one current authoritative pool for both provider aliases and invalidates a negative cache when evidence changes", async () => {
  const { rawPool } = await import("./pool-fixture"),
    { resolveAlias, poolProof } = await import("../src/worker/dex"),
    { stableMints } = await import("../src/worker/quotes"),
    { aliasCache } = await import("../src/worker/normalize");
  const sample = {
      ...token,
      mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    },
    quote = stableMints["usd-coin"].mint,
    raw = rawPool(sample.mint, "dex", quote);
  const pool = poolProof(raw, asset.id, sample, "test", now)!;
  expect(
    poolProof(raw, asset.id, sample, "fixture", now, [
      {
        id: "solana_" + sample.mint,
        type: "token",
        attributes: {
          address: sample.mint,
          coingecko_coin_id: "unrelated-token",
        },
      },
    ]),
  ).toBeNull();
  const verify = (proofs: (typeof pool)[], at = now) =>
    resolveAlias(
      asset.id,
      sample,
      sample.mint.toUpperCase(),
      quote.toUpperCase(),
      "usd-coin",
      "dex",
      proofs,
      at,
    );
  expect(verify([pool])).toMatchObject({
    base: sample.mint,
    quote,
    priceBasis: "pool-implied",
  });
  for (const changed of [
    { asset: "another" },
    { issuer: "another" },
    { coin: "another" },
    { dex: "other" },
    { quoteId: "tether" },
  ])
    expect(verify([{ ...pool, ...changed }])).toBeNull();
  expect(verify([pool, { ...pool, pool: mint }])).toBeNull();
  expect(verify([pool], now + 7 * 86400000)).toBeNull();
  expect(
    poolProof(
      { ...raw, id: "eth_" + raw.attributes.address },
      asset.id,
      sample,
      "test",
      now,
    ),
  ).toBeNull();
  expect(
    poolProof(rawPool(sample.mint, "dex", mint), asset.id, sample, "test", now),
  ).toBeNull();
  const cache = aliasCache([], [sample]);
  const ticker = {
    ...rawTicker(),
    coin_id: sample.id,
    base: sample.mint.toUpperCase(),
    target: quote.toUpperCase(),
    target_coin_id: "usd-coin",
    market: { identifier: "dex", name: "Fixture" },
  };
  function rawTicker() {
    return {
      last: 100,
      last_traded_at: time,
      converted_last: { usd: 100 },
      is_stale: false,
      is_anomaly: false,
    };
  }
  expect(
    legsOf(
      [ticker],
      asset.id,
      [sample],
      { dex: { kind: "DEX" } },
      time,
      60,
      undefined,
      [],
      cache,
    ),
  ).toHaveLength(0);
  expect(Object.values(cache.decisions)[0].reason).toBe("no verified pool");
  const updated = aliasCache([pool], [sample], cache);
  expect(
    legsOf(
      [ticker],
      asset.id,
      [sample],
      { dex: { kind: "DEX" } },
      time,
      60,
      undefined,
      [pool],
      updated,
    )[0],
  ).toMatchObject({
    mint: sample.mint,
    nativePrice: "100",
    up: null,
    pool: pool.pool,
    baseAlias: ticker.base,
    quoteAlias: ticker.target,
  });
  expect(Object.values(updated.decisions)[0].reason).toBe("verified");
});
it("uses the verified account rate, an optional lower cap and progressive recovery", async () => {
  const { workingRate } = await import("../src/worker/budget");
  expect(workingRate(500)).toBe(450);
  expect(workingRate(500, 120)).toBe(120);
  expect(workingRate(500, 500, 0)).toBe(112);
  expect(workingRate(500, 500, 0.5)).toBe(225);
  expect(() => workingRate(0)).toThrow();
});

it("uses exact pool links to resolve an ambiguous venue and verifies the quote from the pool", async () => {
  const { poolProof } = await import("../src/worker/dex");
  const { rawPool } = await import("./pool-fixture");
  const quote = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
  const pool = "11111111111111111111111111111111";
  const other = "SysvarRent111111111111111111111111111111111";
  const proofs = [
    poolProof(
      rawPool(quote, "manifest", mint, pool),
      asset.id,
      token,
      "fixture",
      now,
    )!,
    poolProof(
      rawPool(mint, "manifest", quote, other),
      asset.id,
      token,
      "fixture",
      now,
    )!,
  ];
  const ticker = {
    ...raw,
    base: mint.toUpperCase(),
    target: quote.toUpperCase(),
    target_coin_id: null,
    market: { identifier: "manifest", name: "Manifest" },
  };
  const registry = { manifest: { kind: "DEX" as const } };
  expect(
    legsOf([ticker], asset.id, [token], registry, time, 120, undefined, proofs),
  ).toHaveLength(0);
  const [verified] = legsOf(
    [{ ...ticker, trade_url: "https://app.manifest.trade/market/" + pool }],
    asset.id,
    [token],
    registry,
    time,
    120,
    undefined,
    proofs,
  );
  expect(verified).toMatchObject({
    pool,
    poolExplicit: true,
    quoteId: "tether",
    mint,
  });
});

it("renews CoinGecko UTC month anchors across year and leap-day boundaries", () => {
  vi.stubEnv("COINGECKO_PERIOD_START", "2026-12-01T00:00:00Z");
  vi.stubEnv("COINGECKO_PERIOD_END", "2027-01-01T00:00:00Z");
  expect(billingPeriod(Date.parse("2027-01-01T00:00Z"))).toMatchObject({
    key: "2027-01-01T00:00:00.000Z",
    automatic: true,
  });
  vi.stubEnv("COINGECKO_PERIOD_START", "");
  vi.stubEnv("COINGECKO_PERIOD_END", "");
  expect(billingPeriod(Date.parse("2028-02-29T23:59Z")).end).toBe(
    Date.parse("2028-03-01T00:00Z"),
  );
  vi.stubEnv("COINGECKO_PERIOD_START", "bad");
  expect(() => billingPeriod()).toThrow();
});
