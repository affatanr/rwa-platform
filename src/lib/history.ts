import Decimal from "decimal.js";
import type { Pair, Point } from "./model";
export type Sample = { market: string; time: number; price: string };
export function alignHistory(
  pair: Pair,
  rows: Sample[],
  step: number,
): Point[] {
  const buckets = new Map<number, { a?: Sample; b?: Sample }>();
  for (const s of rows) {
    const key = Math.floor(s.time / step) * step;
    const b = buckets.get(key) || {};
    if (s.market === pair.low.id && (!b.a || s.time > b.a.time)) b.a = s;
    else if (s.market === pair.high.id && (!b.b || s.time > b.b.time)) b.b = s;
    buckets.set(key, b);
  }
  // Trades a second apart can straddle a display bucket. Match adjacent
  // singletons once; keep each source timestamp for the tooltip and skew check.
  for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
    const left = buckets.get(key),
      right = buckets.get(key + step);
    if (!left || !right || (left.a && left.b) || (right.a && right.b)) continue;
    const a = left.a ?? right.a,
      b = left.b ?? right.b;
    if (!a || !b || Math.abs(a.time - b.time) > Math.min(step, 300000))
      continue;
    buckets.delete(key);
    buckets.set(key + step, { a, b });
  }
  const out: Point[] = [];
  for (const [time, b] of [...buckets].sort((a, b) => a[0] - b[0])) {
    const prev = out.at(-1);
    if (prev && time - prev.time > step)
      out.push({ time: prev.time + step, low: null, high: null, spread: null });
    const value = (s: Sample | undefined, shares: string | undefined) =>
      s ? new Decimal(s.price).div(shares || 1) : null;
    const a = value(
        b.a,
        pair.mode === "issuer" ? pair.low.unit?.shares : undefined,
      ),
      c = value(
        b.b,
        pair.mode === "issuer" ? pair.high.unit?.shares : undefined,
      );
    out.push({
      time,
      lowTime: b.a?.time,
      highTime: b.b?.time,
      low: a?.toNumber() ?? null,
      high: c?.toNumber() ?? null,
      spread:
        a && c && Math.abs(b.a!.time - b.b!.time) <= 300000
          ? c.div(a).minus(1).times(100).toNumber()
          : null,
    });
  }
  return out;
}
