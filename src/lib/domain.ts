import Decimal from "decimal.js";
import { createHash } from "node:crypto";
import type { Asset, Leg, Pair } from "./model";
export const idFor = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
export function usable(leg: Leg, now = Date.now()) {
  const trade = now - Date.parse(leg.at),
    observed = now - Date.parse(leg.observed);
  const fetchAge = leg.fetched === null ? null : now - Date.parse(leg.fetched);
  return (
    Number.isFinite(Number(leg.price)) &&
    Number(leg.price) > 0 &&
    !leg.flag &&
    (fetchAge === null || fetchAge >= -30000) &&
    trade >= -30000 &&
    trade <= 900000 &&
    observed >= -30000 &&
    observed <= Math.max(300000, leg.interval * 2000) &&
    new Decimal(leg.price).gt(0)
  );
}
export function perUnit(l: Leg, issuer: boolean) {
  return new Decimal(l.nativePrice!).div(issuer ? l.unit!.shares : 1);
}
export function pairs(
  asset: Asset,
  legs: Leg[],
  partial: boolean,
  now = Date.now(),
  minimum = 0.25,
): Pair[] {
  const families = new Map<string, Leg>();
  for (const leg of legs.filter(
    (l) =>
      usable(l, now) && (l.quoteId === "usd-coin" || l.quoteId === "tether"),
  )) {
    const k = JSON.stringify([
      leg.asset,
      leg.coin,
      leg.mint,
      leg.issuer,
      leg.quoteId,
      leg.family,
    ]);
    const old = families.get(k);
    if (!old || leg.at > old.at || (leg.at === old.at && leg.id < old.id))
      families.set(k, leg);
  }
  const good = [...families.values()];
  const results: Pair[] = [];
  for (let i = 0; i < good.length; i++)
    for (const b of good.slice(i + 1)) {
      const a = good[i];
      if (
        !a.quoteId ||
        a.quoteId !== b.quoteId ||
        !a.nativePrice ||
        !b.nativePrice ||
        !Number.isFinite(+a.nativePrice) ||
        !Number.isFinite(+b.nativePrice) ||
        +a.nativePrice <= 0 ||
        +b.nativePrice <= 0 ||
        a.asset !== asset.id ||
        b.asset !== asset.id ||
        Math.abs(Date.parse(a.at) - Date.parse(b.at)) > 300000
      )
        continue;
      const issuer = a.mint !== b.mint;
      if (issuer) {
        if (
          a.coin === b.coin ||
          a.issuer === b.issuer ||
          !a.unit ||
          !b.unit ||
          a.unit.rights !== b.unit.rights ||
          ![a.unit, b.unit].every(
            (u) =>
              u.source.startsWith("https://") &&
              Date.parse(u.effective) <= now &&
              Date.parse(u.expires || "") > now &&
              Number.isFinite(Number(u.shares)) &&
              Number(u.shares) > 0 &&
              new Decimal(u.shares).gt(0),
          )
        )
          continue;
      } else if (
        !a.family ||
        !b.family ||
        a.family === b.family ||
        a.coin !== b.coin ||
        a.issuer !== b.issuer
      )
        continue;
      const [low, high] = perUnit(a, issuer).lt(perUnit(b, issuer))
        ? [a, b]
        : [b, a];
      const base = perUnit(low, issuer);
      const delta = perUnit(high, issuer).minus(base);
      const spread = delta.div(base).times(100);
      if (spread.gt(100) || spread.lt(minimum)) continue;
      const min = (x: string | null, y: string | null) =>
        x !== null && y !== null ? Decimal.min(x, y).toString() : null;
      const mode = issuer ? "issuer" : "exchange";
      const seen = new Date(now).toISOString();
      results.push({
        id: idFor(mode, asset.id, low.id, high.id),
        asset: asset.id,
        name: asset.name,
        symbol: asset.symbol,
        image: asset.image,
        mode,
        low,
        high,
        spread: spread.toString(),
        difference: delta.times(low.price).div(low.nativePrice!).toString(),
        volume: min(low.volume, high.volume),
        depth: min(low.up, high.down),
        since: seen,
        seen,
        closed: null,
        partial,
      });
    }
  return results;
}
