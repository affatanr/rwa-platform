import type { Row, Sql } from "postgres";
import type { Provider } from "./budget";
import { stagingTicker } from "./normalize";
import type { Leg, Token } from "../lib/model";
import { exchangePlan, type MarketJob } from "./batch-plan";
import { safeReason } from "./errors";

export const batchKey = (coin: string, venue: string, quote: string) =>
  JSON.stringify([coin, venue, quote]);
export function batchCoverage(legs: Leg[], tokens: Token[]) {
  const cex = legs.filter((l) => l.kind === "CEX");
  if (!cex.length) return null;
  return {
    venues: [...new Set(cex.map((l) => l.venue))].sort(),
    keys: cex.map((l) => batchKey(l.coin, l.venue, l.quoteId!)).sort(),
    depthKeys: cex
      .filter((l) => l.up !== null && l.down !== null)
      .map((l) => batchKey(l.coin, l.venue, l.quoteId!)),
    coins: tokens.map((t) => t.id).sort(),
  };
}

type Ticker = NonNullable<ReturnType<typeof stagingTicker>>;
type Packet = {
  rows: Ticker[];
  times: string[];
  observed: string;
  fingerprint: string;
  pages: number;
  partial: boolean;
  shared: true;
  diagnostics?: Record<string, number>;
};
function marketJob(
  row: Row,
  fingerprint = row.schedule?.fingerprint,
): MarketJob | null {
  const coverage = row.schedule?.batchCoverage;
  if (
    !fingerprint ||
    !coverage?.venues?.length ||
    !coverage?.keys?.length ||
    !coverage?.coins?.length ||
    coverage.coins.length > 40
  )
    return null;
  return {
    id: row.id,
    coverage,
    fingerprint,
    baseline: Math.max(1, Number(row.schedule.fullPages) || 1),
  };
}
// Keep the planner's observations local. The DB still decides who is due
// and sends new coverage whenever a key, fingerprint or page count changes.
const plans = new WeakMap<
  Sql,
  Map<string, { digest: string; schedule: Row }>
>();
const inFlight = new WeakMap<Sql, Map<string, Promise<void>>>();
export async function sharedCex(
  db: Sql,
  p: Provider,
  row: Row,
  fingerprint: string,
  planEnabled = true,
) {
  const key = "cex-batch:" + row.id;
  const pending = inFlight.get(db) ?? new Map<string, Promise<void>>();
  inFlight.set(db, pending);
  async function readPacket() {
    const [saved] =
      await db`select data from rwabit.control where id=${key} and at>now()-interval '90 seconds'
        and data->>'fingerprint'=${fingerprint}
        and (data->>'observed')::timestamptz>${new Date(row.scanned ?? 0).toISOString()}::timestamptz`;
    if (
      saved?.data.fingerprint === fingerprint &&
      Date.parse(saved.data.observed) > new Date(row.scanned ?? 0).getTime()
    )
      return { ...saved.data, diagnostics: undefined } as Packet;
    return null;
  }
  if (pending.has(row.id)) {
    await pending.get(row.id);
    return readPacket();
  }
  const saved = await readPacket();
  if (saved) return saved;
  // A due asset-wide audit already supplies its CEX observations. Keep that
  // independent deadline from causing an otherwise redundant batch request.
  if (!planEnabled) return null;
  const anchor = marketJob(row, fingerprint);
  if (!anchor || Date.now() - Number(row.schedule.fullAt) >= 30 * 60000)
    return null;
  let cache = plans.get(db);
  if (!cache) plans.set(db, (cache = new Map()));
  const offered = new Map(cache);
  const known = Object.fromEntries(
    [...offered].map(([id, entry]) => [id, entry.digest]),
  );
  const others =
    await db`with candidates as (select a.id,a.due,a.tier,jsonb_build_object('fingerprint',schedule->'fingerprint',
      'fullPages',schedule->'fullPages','batchCoverage',schedule->'batchCoverage') schedule from rwabit.eligible_asset a
    where id<>${row.id} and not coalesce(schedule?'claimedDue',false) and due<=now()+least(45,greatest(5,coalesce((schedule->>'interval')::int,60)/10))*interval '1 second'
    and mapped>now()-interval '7 days' and (schedule->>'fullAt')::bigint>${Date.now() - 30 * 60000}
    and schedule->'batchCoverage' is not null
    and (not exists(select 1 from rwabit.control p where p.id like 'dex-pool:%' and p.data->>'asset'=a.id
       and (p.data->>'verified')::bigint>extract(epoch from now()-interval '7 days')*1000)
      or (schedule->'dexTicker'->>'reuseUntil')::bigint>extract(epoch from greatest(now(),a.due))*1000)
    and not exists(select 1 from rwabit.control
       where id=concat('cex-batch:',a.id) and at>now()-interval '90 seconds')
    order by due,tier,id limit 31), hashed as materialized (
      select *,encode(sha256(convert_to(schedule::text,'UTF8')),'hex') digest from candidates
    ) select id,case when (${JSON.stringify(known)}::text::jsonb->>id) is distinct from digest
      then jsonb_build_object('digest',digest,'schedule',schedule) end changed from hashed order by due,tier,id`;
  for (const candidate of others) {
    const entry = candidate.changed ?? offered.get(candidate.id);
    candidate.schedule = entry.schedule;
    if (
      candidate.changed &&
      Buffer.byteLength(JSON.stringify(entry)) <= 16384
    ) {
      cache.set(candidate.id, entry);
      if (cache.size > 96) cache.delete(cache.keys().next().value!);
    }
  }
  // Another anchor can include us while our SELECT is outstanding. Only
  // callers sharing actual work wait. Unrelated scans remain concurrent.
  if (pending.has(row.id)) {
    await pending.get(row.id);
    return readPacket();
  }
  const plan = exchangePlan(
    anchor,
    others.flatMap((r) => (pending.has(r.id) ? [] : (marketJob(r) ?? []))),
  );
  if (!plan) return null;
  const { promise, resolve } = Promise.withResolvers<void>();
  for (const job of plan.jobs) pending.set(job.id, promise);
  try {
    return await dispatch(db, p, plan, row.id);
  } finally {
    for (const job of plan.jobs) pending.delete(job.id);
    resolve();
  }
}
async function dispatch(
  db: Sql,
  p: Provider,
  plan: NonNullable<ReturnType<typeof exchangePlan>>,
  anchor: string,
) {
  const observed = new Date().toISOString();
  const results = new Map<
    string,
    { complete: boolean; rows: { ticker: Ticker; observed: string }[] }
  >();
  let pages = 0,
    failures = 0,
    stop = false;
  for (const request of plan.requests) {
    if (stop) break;
    const listing: NonNullable<ReturnType<typeof results.get>> = {
      complete: false,
      rows: [],
    };
    results.set(request.venue, listing);
    const signatures = new Set<string>();
    for (let page = 1; pages + 1 < plan.baseline; page++) {
      try {
        pages++;
        const body = (await p.get(
          "/exchanges/" +
            encodeURIComponent(request.venue) +
            "/tickers?coin_ids=" +
            encodeURIComponent(request.coins.join(",")) +
            "&depth=true&order=base_target&page=" +
            page,
        )) as { tickers?: unknown[] };
        if (!Array.isArray(body.tickers) || body.tickers.length > 100) break;
        const sig = JSON.stringify(body.tickers);
        if (signatures.has(sig)) break;
        signatures.add(sig);
        const time = new Date().toISOString();
        let malformed = false;
        for (const raw of body.tickers) {
          const ticker = stagingTicker(raw);
          if (
            !ticker ||
            ticker.market.identifier !== request.venue ||
            !request.coins.includes(ticker.coin_id)
          ) {
            malformed = true;
            continue;
          }
          listing.rows.push({ ticker, observed: time });
        }
        if (malformed) break;
        if (body.tickers.length < 100) {
          listing.complete = true;
          break;
        }
      } catch (error) {
        failures++;
        const reason = safeReason(error);
        if (p.blocked || reason === "Worker lease lost") throw error;
        stop = [
          "Provider HTTP 429",
          "Rate window full",
          "Provider cooling down",
          "Account credit ceiling reached",
          "Quota unavailable or reserved",
        ].includes(reason);
        break;
      }
    }
  }
  const packets: { id: string; data: Packet }[] = [];
  let satisfied = 0,
    satisfiedBaseline = 0,
    expected = 0,
    returned = 0,
    discovered = 0;
  for (const job of plan.jobs) {
    const { coins, keys, depthKeys, venues } = job.coverage;
    const slice = venues
      .flatMap((v) => results.get(v)?.rows ?? [])
      .filter(({ ticker }) => coins.includes(ticker.coin_id));
    const keyOf = ({ ticker }: (typeof slice)[number]) =>
      batchKey(
        ticker.coin_id,
        ticker.market.identifier,
        ticker.target_coin_id ?? "",
      );
    const got = new Set(slice.map(keyOf));
    const depth = new Set(
      slice
        .filter(
          ({ ticker: t }) =>
            t.cost_to_move_up_usd != null && t.cost_to_move_down_usd != null,
        )
        .map(keyOf),
    );
    const covered = keys.filter(
      (k) => got.has(k) && (!depthKeys?.includes(k) || depth.has(k)),
    ).length;
    expected += keys.length;
    returned += covered;
    discovered += [...got].filter((key) => !keys.includes(key)).length;
    const partial =
      covered < keys.length || venues.some((v) => !results.get(v)?.complete);
    if (!partial) {
      satisfied++;
      satisfiedBaseline += job.baseline;
    }
    const packet: Packet = {
      observed,
      fingerprint: job.fingerprint,
      rows: slice.map((r) => r.ticker),
      times: slice.map((r) => r.observed),
      pages: job.id === anchor ? pages : 0,
      partial,
      shared: true,
    };
    if (slice.length || job.id === anchor)
      packets.push({ id: "cex-batch:" + job.id, data: packet });
  }
  const diagnostics = {
    cexBatchRequests: pages,
    cexExpected: expected,
    cexReturned: returned,
    cexMissing: expected - returned,
    cexNewKeys: discovered,
    cexAvoided: satisfiedBaseline - pages,
    cexFailures: failures,
    dbBatchOperations: 1,
  };
  await db.begin(async (tx) => {
    await p.verifyLease(tx);
    const records = [
      ...packets,
      {
        id: "cex-last-batch",
        data: {
          assets: plan.jobs.length,
          satisfied,
          requests: pages,
          estimatedAvoided: diagnostics.cexAvoided,
          ...diagnostics,
        },
      },
    ];
    await tx`insert into rwabit.control(id,data)
       select id,data from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb) as v(id text,data jsonb)
       on conflict(id) do update set data=excluded.data,at=now()`;
  });
  const current = packets.find(
    (packet) => packet.id === "cex-batch:" + anchor,
  )!;
  return { ...current.data, diagnostics };
}
