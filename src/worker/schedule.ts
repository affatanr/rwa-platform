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
  const allocation = Math.max(0, Math.floor((remaining - overhead) * 0.97));
  const demand = counts.map((n, i) => n * costs[i] * seconds);
  const fixedBackgroundForecast =
    demand[3] / targets[3] + demand[4] / targets[4];
  const priorityForecast = demand[0] / targets[0] + demand[1] / targets[1];
  const targetRegularForecast = Math.ceil(
    fixedBackgroundForecast + priorityForecast,
  );
  const overloadReasons: string[] = [];
  // Six-hour and fourteen-day work retain their target cadence. A physically
  // unfundable fixed workload requires admission control at the cycle gate.
  const regular = fixedBackgroundForecast >= allocation ? 0 : allocation;
  if (!allocation) overloadReasons.push("Regular allocation exhausted");
  else if (!regular)
    overloadReasons.push(
      "Fixed background targets exceed remaining regular allocation",
    );
  const priorityBudget = Math.max(0, regular - fixedBackgroundForecast);
  const priorityFactor = Math.max(
    1,
    priorityForecast / Math.max(1, priorityBudget * (counts[2] ? 0.95 : 1)),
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
  // Ticker snapshots update about once per minute. Faster COLD polling cannot
  // yield additional provider observations even with spare batch capacity.
  const cold = Math.ceil(Math.max(60, demand[2] / Math.max(1, availableCold)));
  const intervals = [
    Math.ceil(targets[0] * priorityFactor),
    Math.ceil(targets[1] * priorityFactor),
    cold,
    targets[3],
    targets[4],
  ];
  const regularForecast = regular
    ? Math.ceil(demand.reduce((sum, n, i) => sum + n / intervals[i], 0))
    : 0;
  return {
    counts,
    costs,
    targets: [...targets],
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
    fixedBackgroundForecast: Math.ceil(fixedBackgroundForecast),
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
    (plan.counts[3] * 60) / targets[3] + (plan.counts[4] * 60) / targets[4];
  const priority =
    (plan.counts[0] * 60) / plan.intervals[0] +
    (plan.counts[1] * 60) / plan.intervals[1];
  const available = Math.max(0, capacity - fixed);
  const coldShare = plan.counts[2] ? Math.min(0.25, available * 0.05) : 0;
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
    targets[3],
    targets[4],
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
