import { it, expect, vi, afterEach } from "vitest";
import { stockConfigured } from "../src/worker/stock";
import { premium } from "../src/lib/tradfi";
import { applyUnits, type UnitReview } from "../src/worker/units";
import { forecast } from "../src/worker/schedule";
import { https, tokensOf, legsOf } from "../src/worker/normalize";
import { allowed } from "../src/worker/budget";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("keeps the unlicensed stock feed offline", async () => {
  vi.stubEnv("TRADFI_ENABLED", "false");
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  expect(stockConfigured()).toBe(false);
  expect(network).not.toHaveBeenCalled();
});
it("uses signed premiums with a fresh real stock reference and open market", () => {
  const now = Date.now();
  const quote = {
    instrument: {
      stock: "s",
      symbol: "S",
      exchange: "TEST",
      currency: "USD" as const,
      feed: "iex" as const,
      rightsSource: "https://issuer.example/rights",
    },
    price: "100",
    asOf: new Date(now).toISOString(),
    marketOpen: true,
    basis: "last trade" as const,
  };
  expect(premium("190", "2", quote, now)).toBe("-5");
  expect(premium("190", "2", { ...quote, marketOpen: false }, now)).toBeNull();
  expect(premium("190", "2", quote, now + 3600000)).toBeNull();
});
it("requires dated issuer evidence for the exact instrument", () => {
  const now = Date.now();
  const token = {
    id: "x",
    mint: "mint",
    symbol: "X",
    issuer: "issuer",
    issuerName: "Issuer",
  };
  const review: UnitReview = {
    coin: "x",
    stock: "s",
    mint: "mint",
    unit: {
      shares: "1",
      rights: "common stock",
      source: "https://issuer.example/legal",
      effective: "2020-01-01",
    },
    expires: new Date(now + 10000).toISOString(),
  };
  expect(applyUnits("s", [token], [review], now)[0].unit).toEqual({
    ...review.unit,
    expires: review.expires,
  });
  expect(applyUnits("other", [token], [review], now)[0].unit).toBeUndefined();
  expect(
    applyUnits("s", [token], [review], now + 20000)[0].unit,
  ).toBeUndefined();
});
it("slows cadence under low budget, storage pressure or higher page counts", () => {
  const plan = (cost: number, pressure = false) =>
    forecast(
      [5, 15, 69, 113, 737],
      Array(5).fill(cost),
      0,
      500000,
      0,
      31 * 86400000,
      0,
      0,
      pressure,
    );
  expect(plan(2).coldSeconds!).toBeGreaterThan(plan(1).coldSeconds!);
  expect(plan(1, true).intervals[0]).toBeGreaterThan(plan(1).intervals[0]);
  expect(allowed(0, 0)).toBe(false);
});
it("excludes invalid mints, unknown venues and credential-bearing links", () => {
  expect(https("http://venue.example")).toBeNull();
  expect(https("https://user@venue.example")).toBeNull();
  expect(
    tokensOf(
      {
        id: "asset",
        asset_type: "stock",
        tokens: [
          {
            id: "coin",
            symbol: "s",
            issuer_details: { id: "i", name: "i" },
            platforms: { solana: "INVALID" },
          },
        ],
      },
      "asset",
    ),
  ).toEqual([]);
  expect(legsOf([{}], "s", [], {}, new Date().toISOString(), 120)).toEqual([]);
});
