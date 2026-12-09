import { createHash } from "node:crypto";
export const tiers = ["HOT", "WARM", "COLD", "ULTRA COLD", "DORMANT"] as const;
export const targets = [60, 120, 0, 21600, 1209600] as const;
export const periodCap = (limit: number) =>
  Math.max(0, Math.min(450000, limit - 50000));
// Stable sub-interval phases separate near-simultaneous completions. A late
// worker plans one future observation, even if many old deadlines were missed.
export function recurringDeadline(
  asset: string,
  started: number,
  seconds: number,
  now = Date.now(),
) {
  const period = seconds * 1000,
    window = Math.min(5000, Math.max(1000, Math.floor(period / 30))),
    phase = createHash("sha256").update(asset).digest().readUInt32BE() % window;
  const target = Math.max(started + period, now + 1000);
  return target + ((phase - (target % window) + window) % window);
}
export function billingPeriod(now = Date.now()) {
  const start = Date.parse(process.env.COINGECKO_PERIOD_START || ""),
    end = Date.parse(process.env.COINGECKO_PERIOD_END || "");
  if (!(
    start <= now &&
    now < end &&
    end - start <= 32 * 86400000 &&
    end - start >= 86400000
  ))
    throw Error("Confirm provider billing period");
  return { start, end, key: new Date(start).toISOString() };
}
export function priorityMinimum() {
  const n = Number(process.env.RWABIT_PRIORITY_MIN_VOLUME_USD || 0);
  if (!Number.isFinite(n) || n < 0)
    throw Error("Invalid ranking volume threshold");
  return n;
}
export type Candidate = {
  id: string;
  tier: number;
  markets: number;
  routes: number;
  spread: number | null;
  validUntil: number;
  awaitingRefresh?: boolean;
};
export function assign(rows: Candidate[], now: number) {
  const active = rows.filter(
    (r) =>
      r.routes > 0 &&
      r.spread !== null &&
      Number.isFinite(r.spread) &&
      r.spread > 0 &&
      r.validUntil >= now,
  );
  // Keep incumbents within the same five-basis-point band to limit boundary churn.
  active.sort(
    (a, b) =>
      Math.floor(b.spread! * 20) - Math.floor(a.spread! * 20) ||
      a.tier - b.tier ||
      b.spread! - a.spread! ||
      a.id.localeCompare(b.id),
  );
  // A missed deadline or an unfinished inspection is no new ranking evidence.
  const top = new Map<string, number>();
  for (const [tier, capacity] of [5, 15].entries()) {
    const held = rows
      .filter((r) => r.tier === tier && r.awaitingRefresh)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, capacity);
    for (const r of held) top.set(r.id, tier);
  }
  for (const [tier, capacity] of [5, 15].entries()) {
    const seats = capacity - [...top.values()].filter((t) => t === tier).length;
    for (const r of active.filter((r) => !top.has(r.id)).slice(0, seats))
      top.set(r.id, tier);
  }
  return new Map(
    rows.map((r) => [
      r.id,
      top.get(r.id) ?? (r.routes ? 2 : r.markets ? 3 : 4),
    ]),
  );
}
export function forecast(
  counts: number[],
  costs: number[],
  used: number,
  limit: number,
  start: number,
  end: number,
  now: number,
  serviceUsed: number,
  pressure = false,
) {
  const seconds = (end - now) / 1000,
    length = (end - start) / 1000;
  if (
    !(seconds > 0 && seconds <= length) ||
    counts.length !== 5 ||
    costs.length !== 5 ||
    [...counts, ...costs, used, limit, serviceUsed].some(
      (n) => !Number.isFinite(n) || n < 0,
    )
  )
    throw Error("Unverified budget inputs");
  const remaining = Math.max(0, periodCap(limit) - used),
    fraction = seconds / length;
  const serviceReserve = Number(process.env.COINGECKO_SERVICE_RESERVE || 30000);
  if (
    !Number.isInteger(serviceReserve) ||
    serviceReserve < 0 ||
    serviceReserve > 450000
  )
    throw Error("Invalid service allocation");
  const overhead = Math.ceil(
    Math.max(
      serviceReserve * fraction,
      ((serviceUsed * seconds) / Math.max(86400, length - seconds)) * 1.1,
    ),
  );
  const regular = Math.max(0, Math.floor((remaining - overhead) * 0.97));
  const demand = counts.map((n, i) => n * Math.max(0.25, costs[i]) * seconds);
  const fixed =
    demand[0] / 60 + demand[1] / 120 + demand[3] / 21600 + demand[4] / 1209600;
  // Preserve some progression through every non-empty tier under pressure.
  const factor = Math.max(
    1,
    fixed / Math.max(1, regular * (counts[2] ? 0.92 : 1)),
    pressure ? 2 : 1,
  );
  const availableCold = regular - fixed / factor;
  const cold = Math.ceil(
    Math.max(121 * factor, demand[2] / Math.max(1, availableCold)),
  );
  const intervals = [
    Math.ceil(60 * factor),
    Math.ceil(120 * factor),
    cold,
    Math.max(Math.ceil(21600 * factor), cold + 1),
    0,
  ];
  intervals[4] = Math.max(Math.ceil(1209600 * factor), intervals[3] + 1);
  const regularForecast = regular
    ? Math.ceil(demand.reduce((a, n, i) => a + n / intervals[i], 0))
    : 0;
  return {
    counts,
    costs,
    intervals,
    coldSeconds: counts[2] && regular ? cold : null,
    seconds,
    used,
    remaining,
    serviceUsed,
    overhead,
    regular,
    regularForecast,
    forecastTotal: used + regularForecast + overhead,
    reason: !regular
      ? "Regular allocation exhausted"
      : factor > 1
        ? "Cadence reduced for budget or storage pressure"
        : "Within allocation",
  };
}

// A serial worker also has a wall-clock limit. Only lengthen the quota plan
// when sustained, measured busy minutes cannot serve its recurring demand.
export function fitCapacity(
  plan: ReturnType<typeof forecast>,
  jobsPerMinute: number,
  discovering: boolean,
) {
  if (!Number.isFinite(jobsPerMinute) || jobsPerMinute <= 0 || !plan.regular)
    return plan;
  const serviceSlot = Math.min(1, jobsPerMinute / 3);
  const capacity = jobsPerMinute - (discovering ? serviceSlot : 0),
    demand = plan.counts.map((n, i) => (n * 60) / plan.intervals[i]);
  const priority = demand[0] + demand[1],
    background = demand.slice(2).reduce((a, b) => a + b, 0);
  const priorityCapacity =
    capacity - (background ? Math.min(background, serviceSlot) : 0);
  const priorityFactor = Math.max(1, priority / priorityCapacity);
  const backgroundFactor = Math.max(
    1,
    background / Math.max(serviceSlot, capacity - priority / priorityFactor),
  );
  if (priorityFactor === 1 && backgroundFactor === 1) return plan;
  const intervals = plan.intervals.map((s, i) =>
    Math.ceil(s * (i < 2 ? priorityFactor : backgroundFactor)),
  );
  for (let i = 1; i < intervals.length; i++)
    intervals[i] = Math.max(intervals[i], intervals[i - 1] + 1);
  const regularForecast = Math.ceil(
    plan.counts.reduce(
      (n, count, i) =>
        n + (count * plan.costs[i] * plan.seconds) / intervals[i],
      0,
    ),
  );
  return {
    ...plan,
    intervals,
    coldSeconds: plan.counts[2] ? intervals[2] : null,
    regularForecast,
    forecastTotal: plan.used + plan.overhead + regularForecast,
    reason: "Cadence reduced for measured worker capacity",
    measuredBusyJobsPerMinute: jobsPerMinute,
  };
}
