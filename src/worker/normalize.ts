import { resolveAlias, type PoolProof } from "./dex";
import { listing, eligibleProduct } from "./eligibility";
import { stableMints, quoteIdentity, venueFamily } from "./quotes";
import { issuerFacility } from "../lib/venues";
import { z } from "zod";
import { isAddress } from "@solana/addresses";
import { idFor } from "../lib/domain";
import type { Asset, Token, Leg } from "../lib/model";
const scalar = z.union([z.string(), z.number()]);
const opt = scalar.nullish();
const image = z.string().nullish();
const date = (x: unknown) =>
  typeof x === "string" && Number.isFinite(Date.parse(x))
    ? new Date(x).toISOString()
    : null;
export const number = (x: unknown) =>
  (typeof x === "number" || (typeof x === "string" && x.trim() !== "")) &&
  Number.isFinite(Number(x))
    ? String(x)
    : null;
export function https(x: unknown) {
  try {
    const u = new URL(String(x));
    return u.protocol === "https:" && !u.username && !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}
const catalog = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    symbol: z.string(),
    asset_type: z.string(),
    image,
    tokenized_market_data: z
      .object({
        current_price: opt,
        market_cap: opt,
        total_volume: opt,
        price_change_percentage_24h: opt,
        last_updated: image,
      })
      .nullish(),
  }),
);
export function assetsOf(body: unknown): Asset[] {
  return catalog
    .parse(body)
    .filter((r) => r.asset_type === "stock" && listing(r.id, r.name, r.symbol))
    .map((r) => ({
      id: r.id,
      name: r.name,
      listing: listing(r.id, r.name, r.symbol)!,
      symbol: r.symbol.toUpperCase(),
      image: https(r.image),
      price: number(r.tokenized_market_data?.current_price),
      volume: number(r.tokenized_market_data?.total_volume),
      cap: number(r.tokenized_market_data?.market_cap),
      change: number(r.tokenized_market_data?.price_change_percentage_24h),
      source: date(r.tokenized_market_data?.last_updated),
    }));
}
export function tokensOf(body: unknown, id: string): Token[] {
  const r = z
    .object({
      id: z.literal(id),
      asset_type: z.literal("stock"),
      tokens: z.array(z.unknown()),
    })
    .parse(body);
  return r.tokens.flatMap((raw) => {
    const parsed = z
      .object({
        id: z.string(),
        symbol: z.string(),
        name: z.string(),
        issuer_details: z.object({ id: z.string().min(1), name: z.string() }),
        platforms: z.object({ solana: z.string() }),
      })
      .safeParse(raw);
    if (!parsed.success || !isAddress(parsed.data.platforms.solana)) return [];
    const t = parsed.data;
    if (!eligibleProduct(t.issuer_details.id, t.id, t.name)) return [];
    return [
      {
        id: t.id,
        mint: t.platforms.solana,
        symbol:
          t.issuer_details.id === "xstocks-ecosystem" && /x$/i.test(t.symbol)
            ? t.symbol.slice(0, -1).toUpperCase() + "x"
            : t.issuer_details.id === "ondo-tokenized-assets" &&
                /on$/i.test(t.symbol)
              ? t.symbol.slice(0, -2).toUpperCase() + "on"
              : t.symbol.toUpperCase(),
        issuer: t.issuer_details.id,
        issuerName: t.issuer_details.name,
      },
    ];
  });
}
export type Registry = Record<string, { kind: "DEX" | "CEX"; host?: string }>;
const ticker = z.object({
  base: z.string(),
  target: z.string(),
  last: scalar,
  market_type: z.string().nullish(),
  instrument_type: z.string().nullish(),
  coin_id: z.string(),
  market: z.object({ identifier: z.string(), name: z.string(), logo: image }),
  last_traded_at: z.string(),
  last_fetch_at: image,
  converted_last: z.object({ usd: scalar }),
  converted_volume: z.object({ usd: opt }).nullish(),
  is_stale: z.boolean(),
  is_anomaly: z.boolean(),
  cost_to_move_up_usd: opt,
  cost_to_move_down_usd: opt,
  trade_url: image,
  target_coin_id: image,
});
export const stagingTicker = (row: unknown) => {
  const parsed = ticker.safeParse(row);
  return parsed.success
    ? {
        ...parsed.data,
        trade_url: https(parsed.data.trade_url),
        market: { ...parsed.data.market, logo: https(parsed.data.market.logo) },
      }
    : null;
};
export const isTicker = (row: unknown) => ticker.safeParse(row).success;
export const coverageCounters = () => ({
  dexRows: 0,
  dexBaseMismatch: 0,
  dexPoolAmbiguous: 0,
  dexNoPoolProof: 0,
  dexQuoteUnresolved: 0,
  dexProductMismatch: 0,
  dexNonSpot: 0,
  dexInvalidObservation: 0,
  dexNormalizedRows: 0,
  issuerFacility: 0,
});
type AliasDecision = { pool: string | null; reason: string; expires: number };
export type AliasCache = {
  revision: string;
  decisions: Record<string, AliasDecision>;
};
export function aliasCache(
  proofs: PoolProof[],
  tokens: Token[],
  previous?: AliasCache,
): AliasCache {
  const revision = idFor(
    ...tokens.map((t) => [t.id, t.issuer, t.mint].join(":")).sort(),
    ...proofs.map((p) => p.pool + ":" + p.verified).sort(),
  );
  return {
    revision,
    decisions:
      previous?.revision === revision
        ? Object.fromEntries(
            Object.entries(previous.decisions).filter(
              ([, v]) => v.expires > Date.now(),
            ),
          )
        : {},
  };
}
// Only known pool-specific paths name a pool. Swap/input/output links name tokens.
export function tickerPool(link: string | null | undefined, venue: string) {
  const url = https(link);
  if (!url) return null;
  const parsed = new URL(url);
  const path =
    parsed.hostname === "www.geckoterminal.com"
      ? /^\/solana\/pools\/([^/]+)\/?$/
      : parsed.hostname === "app.manifest.trade" && venue === "manifest"
        ? /^\/market\/([^/]+)\/?$/
        : null;
  const address = path?.exec(parsed.pathname)?.[1];
  return address && isAddress(address) ? address : null;
}
export function legsOf(
  rows: unknown[],
  asset: string,
  tokens: Token[],
  registry: Registry,
  now: string,
  interval: number,
  diagnostics = coverageCounters(),
  proofs: PoolProof[] = [],
  aliases?: AliasCache,
  sourceTimes?: Map<unknown, string>,
) {
  const unique = new Map<string, Leg>();
  for (const row of rows) {
    const p = ticker.safeParse(row);
    if (!p.success) continue;
    const t = p.data,
      v = Object.hasOwn(registry, t.market.identifier)
        ? registry[t.market.identifier]
        : undefined,
      matches = tokens.filter((a) => a.id === t.coin_id);
    if (t.market.identifier === issuerFacility) {
      diagnostics.issuerFacility++;
      continue;
    }
    if (!v) continue;
    const dex = v.kind === "DEX";
    if (dex) diagnostics.dexRows++;
    if (matches.length !== 1) {
      if (dex) diagnostics.dexProductMismatch++;
      continue;
    }
    if (
      [t.market_type, t.instrument_type].some(
        (v) => v && v.toLowerCase() !== "spot",
      )
    ) {
      if (dex) diagnostics.dexNonSpot++;
      continue;
    }
    const token = matches[0];
    if (
      tokens.some(
        (other) =>
          other.mint === token.mint &&
          (other.id !== token.id || other.issuer !== token.issuer),
      )
    ) {
      if (dex) diagnostics.dexProductMismatch++;
      continue;
    }
    const observed = sourceTimes?.get(row) ?? now;
    const time = Date.parse(observed);
    const explicitPool = dex
      ? tickerPool(t.trade_url, t.market.identifier)
      : null;
    const key = dex
      ? idFor(
          asset,
          token.id,
          token.issuer,
          token.mint,
          t.base,
          t.target,
          t.target_coin_id ?? "",
          t.market.identifier,
          explicitPool ?? "",
        )
      : "";
    const cached = aliases?.decisions[key];
    const proof = !dex
      ? null
      : cached && cached.expires > time
        ? (proofs.find(
            (p) =>
              p.pool === cached.pool &&
              p.verified <= time &&
              p.verified + 7 * 86400000 > time,
          ) ?? null)
        : resolveAlias(
            asset,
            token,
            t.base,
            t.target,
            t.target_coin_id ?? "",
            t.market.identifier,
            proofs,
            time,
            explicitPool,
          );
    if (
      dex &&
      aliases &&
      (!cached || cached.expires <= time) &&
      Object.keys(aliases.decisions).length < 64
    ) {
      const reason = proof
        ? "verified"
        : t.target_coin_id && !Object.hasOwn(stableMints, t.target_coin_id)
          ? "unsupported quote"
          : proofs.some(
                (p) => p.coin === token.id && p.dex === t.market.identifier,
              )
            ? "conflicting or ambiguous alias"
            : "no verified pool";
      aliases.decisions[key] = {
        pool: proof?.pool ?? null,
        reason,
        expires: proof ? proof.verified + 7 * 86400000 : time + 3600000,
      };
    }
    if (
      dex &&
      (!proof ||
        tokens.some(
          (other) =>
            other.id !== token.id &&
            other.mint.toUpperCase() === token.mint.toUpperCase(),
        ))
    ) {
      const candidates = proofs.filter(
        (p) => p.coin === token.id && p.dex === t.market.identifier,
      );
      if (t.target_coin_id && !Object.hasOwn(stableMints, t.target_coin_id))
        diagnostics.dexQuoteUnresolved++;
      else if (!candidates.length) diagnostics.dexNoPoolProof++;
      else if (
        !explicitPool &&
        candidates.filter(
          (p) => p.quoteId === t.target_coin_id || !t.target_coin_id,
        ).length > 1
      )
        diagnostics.dexPoolAmbiguous++;
      else diagnostics.dexBaseMismatch++;
      continue;
    }
    if (!dex && t.base.toUpperCase() !== token.symbol.toUpperCase()) continue;
    const quote = quoteIdentity(
      v.kind,
      proof?.quote ?? t.target,
      proof?.quoteId ?? t.target_coin_id,
    );
    const nativePrice = number(t.last);
    if (!quote) {
      if (dex) diagnostics.dexQuoteUnresolved++;
      continue;
    }
    const at = date(t.last_traded_at),
      price = number(t.converted_last.usd);
    if (
      !at ||
      !price ||
      Number(price) <= 0 ||
      !nativePrice ||
      Number(nativePrice) <= 0
    ) {
      if (dex) diagnostics.dexInvalidObservation++;
      continue;
    }
    if (dex) diagnostics.dexNormalizedRows++;
    const link = https(t.trade_url);
    const url =
      link &&
      v.host &&
      (new URL(link).hostname === v.host ||
        new URL(link).hostname.endsWith("." + v.host))
        ? link
        : null;
    const id = idFor(
      asset,
      token.id,
      token.mint,
      t.market.identifier,
      ...(proof ? ["v3", quote.id, proof.pool] : ["v2", quote.id]),
    );
    const nonneg = (x: unknown) => (Number(x) >= 0 ? number(x) : null);
    const leg: Leg = {
      id,
      ...(proof
        ? {
            pool: proof.pool,
            ...(explicitPool ? { poolExplicit: true } : {}),
            baseAlias: t.base,
            quoteAlias: t.target,
            liquidity: proof.liquidity,
            evidenceAt: new Date(proof.verified).toISOString(),
          }
        : {}),
      asset,
      mint: token.mint,
      coin: token.id,
      issuer: token.issuer,
      symbol: token.symbol,
      venue: t.market.identifier,
      name: t.market.name,
      kind: v.kind,
      quote: quote.symbol,
      quoteId: quote.id,
      nativePrice,
      family: venueFamily(t.market.identifier),
      price,
      volume: nonneg(t.converted_volume?.usd),
      up: dex ? null : nonneg(t.cost_to_move_up_usd),
      down: dex ? null : nonneg(t.cost_to_move_down_usd),
      at,
      observed,
      fetched: date(t.last_fetch_at),
      interval,
      flag: t.is_stale || t.is_anomaly,
      url,
      logo: https(t.market.logo),
      unit: token.unit,
    };
    const prev = unique.get(id);
    if (
      !prev ||
      Number(prev.flag) > Number(leg.flag) ||
      (prev.flag === leg.flag && prev.at < at)
    )
      unique.set(id, leg);
  }
  return [...unique.values()];
}
