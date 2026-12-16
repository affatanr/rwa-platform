import { createHash } from "node:crypto";
export const tiers = ["HOT", "WARM", "COLD", "ULTRA COLD", "DORMANT"] as const;
// Minimum seconds between successful scans. A billing surplus is not
// a reason to poll low-ranked assets at priority rates.
export const targets = [120, 180, 360, 21600, 1209600] as const;
type TrafficMode = ReturnType<typeof import("../db/egress").egressMode>;
export function cadence(mode: TrafficMode) {
  switch (mode) {
    case "protective":
      return [150, 240, 420, 43200, targets[4]];
    case "reduced":
      return [120, 210, 405, 32400, targets[4]];
    default:
      return [...targets];
  }
}
// Slower work must not expand a priority observation beyond five minutes.
// Limit a COLD observation to 7m20s, even during a capacity shortfall.
// Trade age, leg skew, proof and listing expiry remain independent guards.
export function evidenceCadence(tier: number, seconds: number) {
  return Math.min(seconds, tier <= 1 ? 150 : tier === 2 ? 220 : targets[3]);
}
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
  const from = process.env.COINGECKO_PERIOD_START,
    to = process.env.COINGECKO_PERIOD_END;
  const start = Date.parse(from || ""),
    end = Date.parse(to || "");
  const month = (at: number, offset = 0) => {
    const d = new Date(at);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1);
  };
  // Monthly credits replenish on the first, independently of the invoice.
  // An expired, previously confirmed full UTC month can roll forward. Never
  // extrapolate temporary, malformed, future or custom windows.
  if (
    (!from && !to) ||
    (start === month(start) &&
      end === month(start, 1) &&
      now >= start &&
      (now >= end || !process.env.COINGECKO_PERIOD_OPENING_USED))
  ) {
    const current = month(now);
    return {
      start: current,
      end: month(now, 1),
      key: new Date(current).toISOString(),
      automatic: true,
    };
  }
  if (!(
    start <= now &&
    now < end &&
    end - start <= 32 * 86400000 &&
    end - start >= 86400000
  ))
    throw Error("Confirm provider billing period");
  return { start, end, key: new Date(start).toISOString(), automatic: false };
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
  traffic: TrafficMode = "normal",
) {
  const floors = cadence(traffic);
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
  const allocation = Math.max(0, Math.floor((remaining - overhead) * 0.97));
  const demand = counts.map((n, i) => n * costs[i] * seconds);
  // Fit the normal workload first. An egress slowdown must never release
  // its savings into faster scans in another tier.
  const fixedBackgroundForecast =
    demand[3] / targets[3] + demand[4] / targets[4];
  const priorityForecast = demand[0] / targets[0] + demand[1] / targets[1];
  const targetRegularForecast = Math.ceil(
    fixedBackgroundForecast + priorityForecast,
  );
  const overloadReasons: string[] = [];
  // Budget the slower tiers at their selected cadence. A physically
  // unfundable fixed workload requires admission control at the cycle gate.
  const regular = fixedBackgroundForecast >= allocation ? 0 : allocation;
  if (!allocation) overloadReasons.push("Regular allocation exhausted");
  else if (!regular)
    overloadReasons.push(
      "Fixed background targets exceed remaining regular allocation",
    );
  const priorityBudget = Math.max(0, regular - fixedBackgroundForecast);
  // Preserve a share for comparable COLD markets at full seat occupancy.
  // Do not reserve more than this cohort actually needs.
  const coldBudget = Math.min(priorityBudget * 0.4, demand[2] / targets[2]);
  const priorityFactor = Math.max(
    1,
    priorityForecast / Math.max(1, priorityBudget - coldBudget),
    pressure ? 2 : 1,
  );
  if (priorityFactor > 1)
    overloadReasons.push(
      pressure
        ? "Storage pressure limits priority cadence"
        : "Priority targets exceed remaining budget",
    );
  const availableCold = Math.max(
    0,
    priorityBudget - priorityForecast / priorityFactor,
  );
  const cold = Math.ceil(
    Math.max(floors[2], demand[2] / Math.max(1, availableCold)),
  );
  const intervals = [
    Math.max(floors[0], Math.ceil(targets[0] * priorityFactor)),
    Math.max(floors[1], Math.ceil(targets[1] * priorityFactor)),
    cold,
    floors[3],
    floors[4],
  ];
  const regularForecast = regular
    ? Math.ceil(demand.reduce((sum, n, i) => sum + n / intervals[i], 0))
    : 0;
  return {
    counts,
    costs,
    targets: floors,
    traffic,
    intervals,
    coldSeconds: counts[2] && regular ? cold : null,
    seconds,
    used,
    remaining,
    serviceUsed,
    overhead,
    regular,
    regularForecast,
    targetRegularForecast,
    fixedBackgroundForecast: Math.ceil(
      demand[3] / floors[3] + demand[4] / floors[4],
    ),
    forecastTotal: used + regularForecast + overhead,
    overloadReasons,
    reason: overloadReasons.join("; ") || "Within allocation",
  };
}

// Processing capacity excludes idle and downtime. Reserve fixed background and
// discovery capacity before fitting priority work and the residual COLD queue.
export function fitCapacity(
  plan: ReturnType<typeof forecast>,
  jobsPerMinute: number,
  discovering: boolean,
  serviceProcessingFraction = 0,
) {
  if (!Number.isFinite(jobsPerMinute) || jobsPerMinute <= 0 || !plan.regular)
    return plan;
  const measuredServiceShare = Number.isFinite(serviceProcessingFraction)
    ? Math.min(1, Math.max(0, serviceProcessingFraction))
    : 0;
  const serviceSlot = Math.max(
    discovering ? Math.min(1, jobsPerMinute / 3) : 0,
    jobsPerMinute * measuredServiceShare,
  );
  const capacity = jobsPerMinute - serviceSlot;
  const fixed =
    (plan.counts[3] * 60) / plan.intervals[3] +
    (plan.counts[4] * 60) / plan.intervals[4];
  const priority =
    (plan.counts[0] * 60) / plan.intervals[0] +
    (plan.counts[1] * 60) / plan.intervals[1];
  const available = Math.max(0, capacity - fixed);
  const coldShare = Math.min(
    (plan.counts[2] * 60) / plan.intervals[2],
    available * 0.4,
  );
  const priorityFactor = Math.max(
    1,
    priority / Math.max(0.001, available - coldShare),
  );
  const coldCapacity = Math.max(0.001, available - priority / priorityFactor);
  const cold = Math.max(
    plan.intervals[2],
    Math.ceil((plan.counts[2] * 60) / coldCapacity),
  );
  if (priorityFactor === 1 && cold === plan.intervals[2] && fixed < capacity)
    return plan;
  const intervals = [
    Math.ceil(plan.intervals[0] * priorityFactor),
    Math.ceil(plan.intervals[1] * priorityFactor),
    cold,
    plan.intervals[3],
    plan.intervals[4],
  ];
  const regularForecast = Math.ceil(
    plan.counts.reduce(
      (n, count, i) =>
        n + (count * plan.costs[i] * plan.seconds) / intervals[i],
      0,
    ),
  );
  const overloadReasons = [
    ...plan.overloadReasons,
    fixed >= capacity
      ? "Fixed background targets exceed measured worker capacity"
      : "Recurring demand exceeds measured worker capacity",
  ];
  return {
    ...plan,
    intervals,
    coldSeconds: plan.counts[2] ? intervals[2] : null,
    regularForecast,
    forecastTotal: plan.used + plan.overhead + regularForecast,
    overloadReasons,
    reason: overloadReasons.join("; "),
    measuredBusyJobsPerMinute: jobsPerMinute,
    reservedDiscoveryJobsPerMinute: serviceSlot,
    fixedBackgroundJobsPerMinute: fixed,
    capacityOverload: true,
    fixedCapacityOverload: fixed >= capacity,
  };
}
