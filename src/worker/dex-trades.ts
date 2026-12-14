import { isAddress } from "@solana/addresses";
import Decimal from "decimal.js";
import { z } from "zod";
import { idFor } from "../lib/domain";
import type { Leg, Token } from "../lib/model";
import { issuerFacility } from "../lib/venues";
import type { PoolProof } from "./dex";
import { stableMints, venueFamily } from "./quotes";

const address = z.string().refine(isAddress);
const iso = z.iso.datetime({ offset: true });
// Require attributes used as trade evidence, stripping unrelated provider fields
// so cached packets retain neither transaction sender nor unused pool prices.
const trade = z.object({
  id: z.string().regex(/^solana_\S+$/),
  type: z.literal("trade"),
  attributes: z.object({
    pool_address: address,
    pool_dex: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    from_token_amount: z.string(),
    to_token_amount: z.string(),
    price_from_in_usd: z.string(),
    price_to_in_usd: z.string(),
    block_timestamp: iso,
    from_token_address: address,
    to_token_address: address,
    is_anomalous: z.boolean(),
  }),
});
const response = z.object({
  data: z.array(z.unknown()),
  meta: z.object({ next_cursor: z.string().nullable() }).optional(),
});

/** A bounded caller-owned cache can retain only fields consumed by tradesOf.
 * Malformed row placeholders preserve partial coverage on replay.
 */
export function tradeCache(body: unknown) {
  const parsed = response.parse(body);
  return {
    data: parsed.data.map((raw) => {
      const row = trade.safeParse(raw);
      return row.success ? row.data : null;
    }),
    ...(parsed.meta ? { meta: parsed.meta } : {}),
  };
}

function decimal(value: string | null, positive: boolean) {
  if (value === null || !value.trim()) return null;
  try {
    const result = new Decimal(value);
    return result.isFinite() && (positive ? result.gt(0) : result.gte(0))
      ? result
      : null;
  } catch {
    return null;
  }
}

/** Parse an authenticated Solana token-trades response; never fetch upstream.
 * Replays may evaluate a newly confirmed proof at verificationTime, while the
 * observation and trade timestamps remain those of the original response.
 */
export function tradesOf(
  body: unknown,
  asset: string,
  token: Token,
  proofs: PoolProof[],
  observed: string,
  interval: number,
  verificationTime: string = observed,
): {
  legs: Leg[];
  hints: { pool: string; quoteId: string; dex: string }[];
  partial: boolean;
} {
  const parsed = response.parse(body);
  const observation = Date.parse(iso.parse(observed));
  const proofTime = Date.parse(iso.parse(verificationTime));
  z.number().finite().positive().parse(interval);
  const unique = new Map<string, { leg: Leg; tradeId: string }>();
  const hints = new Map<
    string,
    { pool: string; quoteId: string; dex: string }
  >();
  let partial = parsed.meta === undefined || parsed.meta.next_cursor !== null;
  if (!isAddress(token.mint)) return { legs: [], hints: [], partial: true };

  // An identifier must refer to one row. Reject duplicate identifiers rather
  // than allowing provider order to select among contradictory observations.
  const counts = new Map<string, number>();
  for (const row of parsed.data) {
    const id = z.object({ id: z.string() }).safeParse(row);
    if (id.success) counts.set(id.data.id, (counts.get(id.data.id) ?? 0) + 1);
  }
  for (const raw of parsed.data) {
    const result = trade.safeParse(raw);
    if (!result.success) {
      partial = true;
      continue;
    }
    const { id: tradeId, attributes: a } = result.data;
    if (counts.get(tradeId) !== 1) {
      partial = true;
      continue;
    }
    const at = new Date(a.block_timestamp).toISOString();
    const age = observation - Date.parse(at);
    if (
      a.is_anomalous ||
      age > 15 * 60000 ||
      age < -30000 ||
      a.pool_dex === issuerFacility
    )
      continue;

    const stockFrom = a.from_token_address === token.mint;
    const stockTo = a.to_token_address === token.mint;
    if (stockFrom === stockTo) continue;
    const quoteMint = stockFrom ? a.to_token_address : a.from_token_address;
    const quote = Object.entries(stableMints).find(
      ([, entry]) => entry.mint === quoteMint,
    );
    if (!quote) continue;
    const stockAmount = decimal(
      stockFrom ? a.from_token_amount : a.to_token_amount,
      true,
    );
    const quoteAmount = decimal(
      stockFrom ? a.to_token_amount : a.from_token_amount,
      true,
    );
    const usd = decimal(
      stockFrom ? a.price_from_in_usd : a.price_to_in_usd,
      true,
    );
    if (!stockAmount || !quoteAmount || !usd) {
      partial = true;
      continue;
    }
    const native = quoteAmount.div(stockAmount);
    if (!native.isFinite() || !native.gt(0)) {
      partial = true;
      continue;
    }

    const samePool = proofs.filter((proof) => proof.pool === a.pool_address);
    const matches = (proof: PoolProof) =>
      proof.asset === asset &&
      proof.coin === token.id &&
      proof.issuer === token.issuer &&
      proof.dex === a.pool_dex &&
      proof.base === token.mint &&
      proof.quote === quoteMint &&
      proof.quoteId === quote[0];
    if (!samePool.length) {
      const hint = {
        pool: a.pool_address,
        quoteId: quote[0],
        dex: a.pool_dex,
      };
      hints.set(JSON.stringify([hint.pool, hint.quoteId, hint.dex]), hint);
      continue;
    }
    if (samePool.some((proof) => !matches(proof))) continue;
    const current = samePool.filter(
      (proof) =>
        Number.isFinite(proof.verified) &&
        proof.verified <= proofTime &&
        proof.verified + 7 * 86400000 > proofTime,
    );
    if (current.length !== 1) continue;
    const proof = current[0];
    const id = idFor(
      asset,
      token.id,
      token.mint,
      a.pool_dex,
      "v3",
      quote[0],
      proof.pool,
    );
    const leg: Leg & { source: "onchain-trade" } = {
      id,
      source: "onchain-trade",
      asset,
      coin: token.id,
      issuer: token.issuer,
      mint: token.mint,
      symbol: token.symbol,
      kind: "DEX",
      venue: a.pool_dex,
      name: a.pool_dex,
      family: venueFamily(a.pool_dex),
      pool: proof.pool,
      poolExplicit: true,
      baseAlias: token.mint,
      quoteAlias: quoteMint,
      quote: quote[1].symbol,
      quoteId: quote[0],
      nativePrice: native.toString(),
      price: usd.toString(),
      volume: decimal(proof.volume, false)?.toString() ?? null,
      liquidity: decimal(proof.liquidity, false)?.toString() ?? null,
      evidenceAt: new Date(proof.verified).toISOString(),
      up: null,
      down: null,
      at,
      observed,
      fetched: null,
      interval,
      flag: false,
      url: `https://www.geckoterminal.com/solana/pools/${proof.pool}`,
      logo: null,
      unit: token.unit,
    };
    const previous = unique.get(id);
    if (
      !previous ||
      previous.leg.at < at ||
      (previous.leg.at === at && tradeId < previous.tradeId)
    )
      unique.set(id, { leg, tradeId });
  }
  return {
    legs: [...unique.values()]
      .map(({ leg }) => leg)
      .sort((a, b) => a.id.localeCompare(b.id)),
    hints: [...hints.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
    partial,
  };
}
