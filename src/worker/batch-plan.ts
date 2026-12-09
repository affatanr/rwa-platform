// Pack serial provider calls without duplicating an item or delaying the anchor.
export function uniqueItems<T>(
  ordered: T[],
  key: (item: T) => string,
  limit: number,
) {
  const selected = new Map<string, T>();
  for (const item of ordered) {
    const id = key(item);
    if (!selected.has(id)) selected.set(id, item);
    if (selected.size === limit) break;
  }
  return [...selected.values()];
}

export type RequestCoverage = {
  venues: string[];
  coins: string[];
  keys: string[];
  depthKeys?: string[];
};
export type MarketJob = {
  id: string;
  fingerprint: string;
  coverage: RequestCoverage;
  baseline: number;
};
export function exchangePlan(anchor: MarketJob, others: MarketJob[]) {
  // Start with the anchor's exchanges, then add the most reusable work first.
  // Extra exchanges are charged explicitly. A group can contain different sets.
  const jobs = [anchor];
  const venues = new Set(anchor.coverage.venues);
  const coins = new Set(anchor.coverage.coins);
  for (const candidate of [...others].sort(
    (a, b) =>
      a.coverage.venues.filter((v) => !venues.has(v)).length -
      b.coverage.venues.filter((v) => !venues.has(v)).length,
  )) {
    if (!candidate.coverage.venues.some((v) => venues.has(v))) continue;
    if (candidate.coverage.coins.some((c) => coins.has(c))) continue;
    if (coins.size + candidate.coverage.coins.length > 40) continue;
    jobs.push(candidate);
    candidate.coverage.venues.forEach((v) => venues.add(v));
    candidate.coverage.coins.forEach((c) => coins.add(c));
  }
  const baseline = jobs.reduce((total, job) => total + job.baseline, 0);
  if (jobs.length < 2 || baseline <= venues.size) return null;
  return {
    jobs,
    baseline,
    requests: [...venues]
      .sort(
        (a, b) =>
          Number(anchor.coverage.venues.includes(b)) -
          Number(anchor.coverage.venues.includes(a)),
      )
      .map((venue) => ({
        venue,
        coins: jobs
          .filter((j) => j.coverage.venues.includes(venue))
          .flatMap((j) => j.coverage.coins),
      })),
  };
}
