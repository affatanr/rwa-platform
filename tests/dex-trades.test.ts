import { describe, expect, it } from "vitest";
import { idFor } from "../src/lib/domain";
import type { Token } from "../src/lib/model";
import type { PoolProof } from "../src/worker/dex";
import { tradeCache, tradesOf } from "../src/worker/dex-trades";
import { stableMints } from "../src/worker/quotes";
import { proof as poolProof } from "./pool-fixture";

// Synthetic parser fixtures only; no provider calls or production observations.
const observed = "2026-12-09T14:00:00.000Z";
const now = Date.parse(observed);
const asset = "nvidia";
const token: Token = {
  id: "nvidia-xstock",
  issuer: "xstocks-ecosystem",
  issuerName: "xStocks",
  symbol: "NVDAx",
  mint: "So11111111111111111111111111111111111111112",
};
const usdc = stableMints["usd-coin"].mint;
const proof = poolProof(asset, token, "raydium-clmm", usdc, observed);
const raw = {
  id: "solana_test-trade-1",
  type: "trade",
  attributes: {
    pool_address: proof.pool,
    pool_dex: proof.dex,
    block_number: 1,
    tx_hash: "fixture-transaction",
    tx_from_address: "11111111111111111111111111111111",
    from_token_amount: "2",
    to_token_amount: "200.5",
    price_from_in_currency_token: "999",
    price_to_in_currency_token: "999",
    price_from_in_usd: "100.3",
    price_to_in_usd: "1.0005",
    block_timestamp: "2026-12-09T13:59:50Z",
    kind: "sell",
    volume_in_usd: "200.6",
    from_token_address: token.mint,
    to_token_address: usdc,
    is_anomalous: false,
  },
};
const row = (attributes: Record<string, unknown> = {}, id = raw.id) => ({
  ...raw,
  id,
  attributes: { ...raw.attributes, ...attributes },
});
const body = (data: unknown[] = [raw], cursor: string | null = null) => ({
  data,
  meta: { next_cursor: cursor },
});
const parse = (data: unknown[] = [raw], proofs: PoolProof[] = [proof]) =>
  tradesOf(body(data), asset, token, proofs, observed, 120);

describe("verified onchain token trades", () => {
  it("keeps different proven pools on one venue for the same token and quote", () => {
    const other = {
      ...proof,
      pool: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    };
    const result = parse(
      [raw, row({ pool_address: other.pool }, "solana_test-trade-2")],
      [proof, other],
    );
    expect(new Set(result.legs.map((l) => l.id)).size).toBe(2);
    expect(new Set(result.legs.map((l) => l.pool))).toEqual(
      new Set([proof.pool, other.pool]),
    );
  });
  it("uses executed amounts, actual stock USD price and proof pool volume", () => {
    const result = parse();
    expect(result.partial).toBe(false);
    expect(result.hints).toEqual([]);
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0]).toMatchObject({
      id: idFor(
        asset,
        token.id,
        token.mint,
        proof.dex,
        "v3",
        "usd-coin",
        proof.pool,
      ),
      source: "onchain-trade",
      asset,
      coin: token.id,
      issuer: token.issuer,
      mint: token.mint,
      family: "raydium",
      kind: "DEX",
      pool: proof.pool,
      poolExplicit: true,
      quoteId: "usd-coin",
      quote: "USDC",
      nativePrice: "100.25",
      price: "100.3",
      volume: proof.volume,
      liquidity: proof.liquidity,
      up: null,
      down: null,
      observed,
      at: "2026-12-09T13:59:50.000Z",
      fetched: null,
      flag: false,
      url: `https://www.geckoterminal.com/solana/pools/${proof.pool}`,
    });
    expect(result.legs[0].volume).not.toBe(raw.attributes.volume_in_usd);
    expect(result.legs[0].nativePrice).not.toBe(
      raw.attributes.price_from_in_currency_token,
    );
  });

  it("normalizes a reversed swap using the stock side rather than buy/sell or field order", () => {
    const result = parse([
      row({
        from_token_address: usdc,
        to_token_address: token.mint,
        from_token_amount: "200.5",
        to_token_amount: "2",
        price_from_in_usd: "1.0005",
        price_to_in_usd: "100.3",
        kind: "buy",
      }),
    ]);
    expect(result.legs[0]).toMatchObject({
      nativePrice: "100.25",
      price: "100.3",
      mint: token.mint,
      quoteId: "usd-coin",
    });
  });

  it("retains decimal precision in small token amounts", () => {
    const result = parse([
      row({
        from_token_amount: "0.00000000000000000002",
        to_token_amount: "0.000000000000000002005",
      }),
    ]);
    expect(result.legs[0].nativePrice).toBe("100.25");
  });

  it("keeps unknown exact-mint pool evidence as a hint until explicitly proven", () => {
    expect(parse([raw], [])).toEqual({
      legs: [],
      hints: [{ pool: proof.pool, quoteId: proof.quoteId, dex: proof.dex }],
      partial: false,
    });
    const verifiedLater = { ...proof, verified: now + 10000 };
    expect(parse([raw], [verifiedLater]).legs).toEqual([]);
    const replay = tradesOf(
      body(),
      asset,
      token,
      [verifiedLater],
      observed,
      120,
      new Date(now + 10000).toISOString(),
    );
    expect(replay.legs[0]).toMatchObject({
      observed,
      at: "2026-12-09T13:59:50.000Z",
      evidenceAt: new Date(now + 10000).toISOString(),
    });
  });

  it.each([
    ["asset", "other-stock"],
    ["coin", "other-coin"],
    ["issuer", "other-issuer"],
    ["base", usdc],
    ["quote", stableMints.tether.mint],
    ["quoteId", "tether"],
    ["dex", "orca_whirlpool"],
    ["verified", now + 1],
    ["verified", now - 7 * 86400000],
  ])("rejects known pool proof conflict or expiry: %s=%s", (field, value) => {
    const result = parse([raw], [{ ...proof, [field]: value }]);
    expect(result.legs).toEqual([]);
    expect(result.hints).toEqual([]);
  });

  it("rejects conflicting pool owners even alongside a matching proof", () => {
    expect(
      parse([raw], [proof, { ...proof, issuer: "conflicting" }]).legs,
    ).toEqual([]);
  });

  it.each([
    { from_token_address: token.mint.toUpperCase() },
    { to_token_address: usdc.toUpperCase() },
    { to_token_address: token.mint },
    { from_token_address: usdc },
    { to_token_address: "11111111111111111111111111111111" },
    { pool_dex: "ondo_global_markets" },
    { is_anomalous: true },
    { block_timestamp: new Date(now - 900001).toISOString() },
    { block_timestamp: new Date(now + 30001).toISOString() },
  ])(
    "withholds non-comparable, anomalous or old/future trade %j",
    (attributes) => {
      const result = parse([row(attributes)]);
      expect(result.legs).toEqual([]);
      expect(result.hints).toEqual([]);
    },
  );

  it.each([-900000, 30000])("accepts freshness boundary at %s ms", (offset) => {
    expect(
      parse([row({ block_timestamp: new Date(now + offset).toISOString() })])
        .legs,
    ).toHaveLength(1);
  });

  it.each(["0", "-1", "NaN", "Infinity", "", "bad", "1e9999999999999999"])(
    "rejects invalid stock and quote amounts and stock USD price %s",
    (value) => {
      for (const field of [
        "from_token_amount",
        "to_token_amount",
        "price_from_in_usd",
      ])
        expect(parse([row({ [field]: value })]).legs).toEqual([]);
    },
  );

  it("preserves unavailable liquidity and market volume without using single-trade volume", () => {
    const result = parse([raw], [{ ...proof, liquidity: null, volume: null }]);
    expect(result.legs[0]).toMatchObject({
      liquidity: null,
      volume: null,
      up: null,
      down: null,
    });
  });

  it("selects newest trade per canonical market with deterministic ID tie-breaking", () => {
    const old = row(
      { block_timestamp: "2026-12-09T13:59:40Z", price_from_in_usd: "99" },
      "solana_old",
    );
    const newer = row({ price_from_in_usd: "101" }, "solana_b");
    const tied = row({ price_from_in_usd: "102" }, "solana_a");
    const forward = parse([old, newer, tied]);
    const reverse = parse([tied, newer, old]);
    expect(forward).toEqual(reverse);
    expect(forward.legs).toHaveLength(1);
    expect(forward.legs[0].price).toBe("102");
  });

  it("rejects repeated trade IDs and keeps other valid rows", () => {
    const result = parse([
      raw,
      row({ price_from_in_usd: "999" }),
      row({}, "solana_unique"),
    ]);
    expect(result.partial).toBe(true);
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].price).toBe("100.3");
  });

  it("keeps good observations when rows are malformed or pagination remains", () => {
    const invalid = [
      null,
      { ...raw, id: "eth_foreign" },
      { ...raw, type: "pool" },
      row({ is_anomalous: undefined }),
      row({ block_timestamp: undefined }),
      row({ pool_address: "not-a-pool" }),
      row({ from_token_amount: 2 }),
      row({ price_from_in_usd: undefined }),
    ];
    for (const malformed of invalid) {
      const result = parse([row({}, "solana_good"), malformed]);
      expect(result.partial).toBe(true);
      expect(result.legs).toHaveLength(1);
    }
    expect(
      tradesOf(body([raw], "more"), asset, token, [proof], observed, 120),
    ).toMatchObject({
      partial: true,
      legs: [expect.objectContaining({ price: "100.3" })],
    });
    expect(
      tradesOf({ data: [raw] }, asset, token, [proof], observed, 120).partial,
    ).toBe(true);
  });

  it("projects only consumed evidence and replays cached packets without unused provider fields", () => {
    const cached = tradeCache(body([raw]));
    expect(cached.data[0]?.attributes).toEqual({
      pool_address: proof.pool,
      pool_dex: proof.dex,
      from_token_amount: "2",
      to_token_amount: "200.5",
      price_from_in_usd: "100.3",
      price_to_in_usd: "1.0005",
      block_timestamp: raw.attributes.block_timestamp,
      from_token_address: token.mint,
      to_token_address: usdc,
      is_anomalous: false,
    });
    expect(tradesOf(cached, asset, token, [proof], observed, 120)).toEqual(
      parse(),
    );
    const partial = tradeCache(body([raw, { unrelated: "malformed" }], "next"));
    expect(partial.data[1]).toBeNull();
    expect(
      tradesOf(partial, asset, token, [proof], observed, 120),
    ).toMatchObject({
      partial: true,
      legs: [expect.objectContaining({ nativePrice: "100.25" })],
    });
  });

  it.each([
    null,
    [],
    {},
    { data: null },
    { data: [], meta: { next_cursor: 1 } },
  ])("throws for malformed response envelope %j", (invalid) => {
    expect(() =>
      tradesOf(invalid, asset, token, [proof], observed, 120),
    ).toThrow();
  });
});
