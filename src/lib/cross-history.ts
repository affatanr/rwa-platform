import { bestObservation } from "./cross-issuer";
import type { CrossPoint, IssuerHistory, IssuerMarket } from "./cross-types";
import type { Sample } from "./history";

// Only worker-accepted native trades enter sample/hourly. Historical validity
// belongs to those observations, independent of the latest ticker's age/flags.
export function issuerHistory(
  markets: IssuerMarket[],
  samples: Sample[],
  resolution: number,
): IssuerHistory {
  const byId = new Map(markets.map((m) => [m.id, m])),
    step = resolution * 1000;
  const buckets = new Map<number, Map<string, IssuerMarket>>();
  for (const sample of samples) {
    const m = byId.get(sample.market);
    if (!m || !Number.isFinite(+sample.price) || +sample.price <= 0) continue;
    const key = Math.floor(sample.time / step) * step;
    const bucket = buckets.get(key) ?? new Map<string, IssuerMarket>();
    if (Date.parse(bucket.get(m.id)?.at ?? "") >= sample.time) continue;
    bucket.set(m.id, {
      ...m,
      nativePrice: sample.price,
      at: new Date(sample.time).toISOString(),
    });
    buckets.set(key, bucket);
  }
  const points: CrossPoint[] = [];
  let run: { start: number; at: number; low: string; high: string } | undefined;
  let unmatched: IssuerMarket[] = [];
  for (const [time, bucket] of [...buckets].sort((a, b) => a[0] - b[0])) {
    const prices: CrossPoint["prices"] = Object.create(null);
    const previous = points.at(-1);
    if (previous && time > previous.time + step) {
      // Preserve elapsed spacing on the chart. The read windows contain at
      // most 289 slots. Never expand an unbounded caller-provided gap.
      for (
        let gap = previous.time + step;
        gap < time && gap <= previous.time + step * 289;
        gap += step
      )
        points.push({ time: gap, prices: {}, discrepancy: null });
      run = undefined;
      unmatched = [];
    }
    // Last actual trade per product, with deterministic venue tie-break.
    const legs = [...bucket.values()].sort((a, b) => a.id.localeCompare(b.id));
    for (const m of legs) {
      const at = Date.parse(m.at);
      if (!prices[m.coin] || prices[m.coin].at < at)
        prices[m.coin] = { value: m.nativePrice, at, venue: m.name };
    }
    // Two trades can straddle a chart boundary. Pair adjacent unmatched
    // buckets once, keeping prices at their true times and never carrying forward.
    let best = bestObservation(legs);
    if (!best && unmatched.length) {
      const prior = new Set(unmatched);
      best = bestObservation(
        [...unmatched, ...legs],
        (l, h) =>
          prior.has(l) !== prior.has(h) &&
          Math.abs(Date.parse(l.at) - Date.parse(h.at)) <= step,
      );
    }
    unmatched = best ? [] : legs;
    let discrepancy: CrossPoint["discrepancy"] = null;
    if (best) {
      const { low, high, spread } = best,
        at = Math.max(Date.parse(low.at), Date.parse(high.at));
      let durationMs = null;
      if (spread.gt(0) && step <= 300000) {
        if (
          run &&
          run.low === low.id &&
          run.high === high.id &&
          at - run.at <= 300000
        ) {
          durationMs = at - run.start;
          run.at = at;
        } else run = { start: at, at, low: low.id, high: high.id };
      } else run = undefined;
      discrepancy = {
        spread: spread.toString(),
        low: low.issuerName + " " + low.symbol + " · " + low.name,
        high: high.issuerName + " " + high.symbol + " · " + high.name,
        at,
        durationMs,
      };
    } else run = undefined;
    points.push({ time, prices, discrepancy });
  }
  return { points, resolution };
}
