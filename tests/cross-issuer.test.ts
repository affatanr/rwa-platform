import { it, expect } from "vitest";
import { issuerMarket, selectComparisons } from "../src/lib/cross-issuer";
import { issuerHistory } from "../src/lib/cross-history";
import { stock, market, tokens, time } from "./issuer-fixture";
import type { IssuerMarket } from "../src/lib/cross-types";
const page = { page: 1, pageSize: 25, offset: 0 };
const scan = (markets: IssuerMarket[], params = "") =>
  selectComparisons(
    [{ ...stock, markets }],
    new URLSearchParams(params),
    page,
    time,
  );
it("uses the largest valid relative discrepancy when extremes are from one issuer, without assumed units", () => {
  const { items, summary } = scan(stock.markets);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    basis: "reported-token",
    normalization: "unverified",
    low: { symbol: "EXMon", nativePrice: "102" },
    high: { symbol: "EXMx", nativePrice: "105" },
    difference: "3",
    issuerCount: 2,
    registeredIssuerCount: 3,
    marketCount: 3,
    depth: null,
  });
  expect(+items[0].spread).toBeCloseTo((100 * 3) / 102);
  expect(summary.stocks).toBe(1);
  const small = scan([
    market(0, "100"),
    market(1, "100.0021", {
      unit: { shares: "2", rights: "unknown", effective: "", source: "" },
    }),
  ]);
  expect(small.items[0]).toMatchObject({
    spread: "0.0021",
    difference: "0.0021",
    low: { venue: "alpha" },
    high: { venue: "alpha" },
  });
});
it.each(["CEX-CEX", "DEX-CEX", "CEX-DEX", "DEX-DEX"])(
  "supports %s and same venue for distinct mints",
  (direction) => {
    const [a, b] = direction.split("-") as IssuerMarket["kind"][];
    expect(
      scan([
        market(0, "100", { kind: a, pool: "a" }),
        market(1, "101", { kind: b, pool: "b" }),
      ]).total,
    ).toBe(1);
  },
);
it("reselects after issuer, venue, search, volume and depth filters", () => {
  const markets = [
    ...stock.markets,
    market(2, "109", { volume: "1900", up: null, down: null }),
  ];
  for (const q of [
    "issuer=ondo-tokenized-assets,securitize-ecosystem",
    "q=ondO",
  ])
    expect(scan(markets, q).items[0].low.symbol).toBe("EXMon");
  for (const q of ["exclude=delta", "groups=DEX", "minDepth=1"])
    expect(scan(stock.markets, q).items[0].difference).toBe("2");
  for (const q of [
    "groups=CEX",
    "minSpread=3",
    "quote=tether",
    "exclude=alpha",
    "issuer=ondo-tokenized-assets",
    "issuer=other",
    "minVolume=5001",
    "q=other",
  ])
    expect(scan(stock.markets, q).total).toBe(0);
  expect(scan(markets, "minVolume=2000").items[0].marketCount).toBe(3);
  expect(scan(markets, "minDepth=100").items[0]).toMatchObject({
    marketCount: 2,
    issuerCount: 2,
    depth: "2000",
  });
  expect(
    scan(markets, "groups=DEX&issuer=xstocks-ecosystem,ondo-tokenized-assets")
      .items[0],
  ).toMatchObject({
    low: { nativePrice: "100" },
    high: { nativePrice: "102" },
    issuerCount: 2,
    registeredIssuerCount: 3,
  });
  expect(
    scan(markets, "ids=z&age=1&priority=HOT&hideLow=true&direction=DEX-DEX")
      .items[0],
  ).toMatchObject({
    issuerCount: 3,
    marketCount: 4,
    volume: "1900",
  });
});
it("separates canonical quote identities, orders numerically and counts a stock once", () => {
  const usdt = { quoteId: "tether", quote: "USDT" } as const;
  const legs = [
    market(0, "20"),
    market(1, "22"),
    market(0, "100", usdt),
    market(2, "102", usdt),
  ];
  expect(scan(legs).items.map((i) => i.spread)).toEqual(["10", "2"]);
  expect(scan(legs, "dir=asc").items[0].low.quote).toBe("USDT");
  expect(scan(legs).summary).toMatchObject({
    stocks: 1,
    issuers: 3,
    markets: 4,
    highest: "10",
  });
  expect(scan([legs[0], legs[3]]).total).toBe(0);
});
it("rejects the same issuer, ambiguous identity, other listings, flags, expired observations and skew", () => {
  for (const patch of [
    { issuer: tokens[0].issuer },
    { asset: "example-class-b" },
    { coin: tokens[0].id },
    { mint: tokens[0].mint },
    { flag: true },
    { at: new Date(time - 300001).toISOString() },
    { observed: new Date(time - 300001).toISOString() },
    { fetched: new Date(time + 31000).toISOString() },
  ])
    expect(scan([market(0, "100"), market(1, "104", patch)]).total).toBe(0);
  expect(scan([market(0, "100"), market(1, "201")]).total).toBe(0);
  for (const override of [
    { issuer: "fake" },
    { symbol: "OTHER" },
    { quote: "USDT" },
    { venue: "ondo_global_markets" },
    { nativePrice: "0" },
    { asset: "other" },
  ])
    expect(
      issuerMarket(stock.id, tokens, market(0, "10", override), time),
    ).toBeNull();
  expect(
    issuerMarket(
      stock.id,
      tokens,
      market(0, "10", { at: new Date(time - 900001).toISOString() }),
      time,
    )?.status,
  ).toBe("Stale");
  expect(
    issuerMarket(stock.id, tokens, market(0, "10", { flag: true }), time)
      ?.status,
  ).toBe("Flagged");
  expect(
    selectComparisons([stock], new URLSearchParams(), page, time + 86400001)
      .total,
  ).toBe(0);
});
it("uses exact aligned closes only, with observed spans broken on gaps, reversals and hourly rollups", () => {
  const sample = (i: number, t: number, price: string) => ({
    market: "market-" + i,
    time: t,
    price,
  });
  const both = (t: number) => [sample(0, t, "100"), sample(1, t + 1000, "102")];
  const h = issuerHistory(
    stock.markets,
    [
      ...both(0),
      ...both(30000),
      ...both(90000),
      sample(0, 120000, "104"),
      sample(1, 121000, "102"),
      sample(1, 150000, "109"),
    ],
    30,
  );
  expect(h.points.map((p) => p.discrepancy?.durationMs)).toEqual([
    null,
    30000,
    undefined,
    null,
    null,
    undefined,
  ]);
  expect(h.points[2].prices).toEqual({});
  expect(h.points[0].prices["exm-on"]).toMatchObject({
    at: 1000,
    value: "102",
  });
  const hourly = issuerHistory(
    stock.markets,
    [
      ...both(0),
      ...both(3600000),
      sample(0, 7200000, "100"),
      sample(1, 7500001, "102"),
    ],
    3600,
  );
  expect(hourly.points.map((p) => p.discrepancy?.durationMs)).toEqual([
    null,
    null,
    undefined,
  ]);
});

it("matches adjacent singleton intervals once without moving price observations", () => {
  const result = issuerHistory(
    stock.markets,
    [
      { market: "market-0", price: "100", time: 29000 },
      { market: "market-1", price: "103", time: 31000 },
      { market: "market-0", price: "99", time: 60000 },
    ],
    30,
  );
  expect(result.points.map((p) => p.discrepancy?.spread)).toEqual([
    undefined,
    "3",
    undefined,
  ]);
  expect(result.points[0].prices["exm-x"].at).toBe(29000);
  expect(result.points[1].prices["exm-x"]).toBeUndefined();
});

it("counts distinct active products by issuer beyond the winning legs and reports only weaker-leg volume", () => {
  const both = [
    market(0, "100", { volume: null }),
    market(1, "104"),
    market(2, "103"),
  ];
  const result = scan(both);
  expect(result.items[0]).toMatchObject({
    issuerCount: 3,
    registeredIssuerCount: 3,
    marketCount: 3,
    volume: null,
  });
  expect(result.summary).toMatchObject({ issuers: 3, markets: 3 });
  expect(scan(both, "minVolume=1").items[0]).toMatchObject({
    issuerCount: 2,
    marketCount: 2,
    volume: "5000",
  });
});
it("expires both trade and observation ages and reselects renewed observations without a discrepancy floor", () => {
  const at = (t: number) => new Date(t).toISOString();
  for (const field of ["at", "observed"] as const) {
    const limit = field === "at" ? 900000 : 300000;
    const aged = {
      ...stock,
      markets: stock.markets.map((m) => ({ ...m, [field]: at(time - limit) })),
    };
    const read = (item: typeof stock, now: number) =>
      selectComparisons([item], new URLSearchParams("asset=example"), page, now)
        .total;
    expect(read(aged, time)).toBe(1);
    expect(read(aged, time + 1)).toBe(0);
    expect(read(stock, time + 1)).toBe(1);
  }
  expect(scan([market(0, "100"), market(1, "100")]).items[0].spread).toBe("0");
});
