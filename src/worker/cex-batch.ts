import type { Row, Sql } from "postgres";
import type { Provider } from "./budget";
import { stagingTicker } from "./normalize";
import type { Leg, Token } from "../lib/model";
export const batchKey = (coin: string, venue: string, quote: string) =>
  JSON.stringify([coin, venue, quote]);
export function batchCoverage(legs: Leg[], tokens: Token[]) {
  if (
    !legs.length ||
    legs.some((l) => l.kind !== "CEX") ||
    tokens.some((t) => !legs.some((l) => l.coin === t.id))
  )
    return null;
  return {
    venues: [...new Set(legs.map((l) => l.venue))].sort(),
    keys: legs.map((l) => batchKey(l.coin, l.venue, l.quoteId!)).sort(),
    depthKeys: legs
      .filter((l) => l.up !== null && l.down !== null)
      .map((l) => batchKey(l.coin, l.venue, l.quoteId!)),
    coins: tokens.map((t) => t.id).sort(),
  };
}
type Packet = {
  rows: unknown[];
  observed: string;
  fingerprint: string;
  pages: number;
  partial: boolean;
  shared: true;
};
export async function sharedCex(
  db: Sql,
  p: Provider,
  row: Row,
  fingerprint: string,
) {
  const key = "cex-batch:" + row.id;
  const [saved] =
    await db`select data from rwabit.control where id=${key} and at>now()-interval '55 seconds'`;
  if (
    saved?.data.fingerprint === fingerprint &&
    Date.parse(saved.data.observed) > new Date(row.scanned ?? 0).getTime()
  )
    return saved.data as Packet;
  const coverage = row.schedule?.batchCoverage;
  if (
    !coverage ||
    row.partial ||
    !coverage.venues.length ||
    coverage.venues.length > 4 ||
    Date.now() - Number(row.schedule.fullAt) > 600000
  )
    return null;
  const scope = "cex-batch-hold:" + JSON.stringify(coverage.venues);
  const [hold] =
    await db`select 1 from rwabit.control where id=${scope} and at>now()-interval '10 minutes'`;
  if (hold) return null;
  async function cooldown() {
    await db`insert into rwabit.control(id,data) values(${scope},'true') on conflict(id) do update set at=now()`;
    return null;
  }
  const others =
    await db`select a.id,a.tokens,a.schedule from rwabit.eligible_asset a where id<>${row.id} and due<=now() and not partial and schedule->'batchCoverage'->'venues'=${JSON.stringify(coverage.venues)}::text::jsonb and (schedule->>'fullAt')::bigint>${Date.now() - 600000} and not exists(select 1 from rwabit.control where id=concat('cex-batch:',a.id) and at>now()-interval '55 seconds') order by due limit 11`;
  const group = [row, ...others],
    coins = [
      ...new Set<string>(group.flatMap((r) => r.schedule.batchCoverage.coins)),
    ];
  if (
    coins.length > 40 ||
    group.length <= coverage.venues.length ||
    coins.length !==
      group.reduce((n, r) => n + r.schedule.batchCoverage.coins.length, 0)
  )
    return null;
  const observed = new Date().toISOString(),
    rows: NonNullable<ReturnType<typeof stagingTicker>>[] = [];
  let pages = 0;
  for (const venue of coverage.venues) {
    for (let page = 1; ; page++) {
      if (pages + 1 >= group.length) return cooldown();
      const body = (await p.get(
        "/exchanges/" +
          encodeURIComponent(venue) +
          "/tickers?coin_ids=" +
          encodeURIComponent(coins.join(",")) +
          "&depth=true&order=base_target&page=" +
          page,
      )) as { tickers?: unknown[] };
      pages++;
      if (!Array.isArray(body.tickers)) return cooldown();
      for (const raw of body.tickers) {
        const t = stagingTicker(raw);
        if (!t || t.market.identifier !== venue || !coins.includes(t.coin_id))
          return cooldown();
        rows.push(t);
      }
      if (body.tickers.length < 100) break;
    }
  }
  const packets = new Map<string, Packet>();
  for (const r of group) {
    const set = r.schedule.batchCoverage;
    const slice = rows.filter((t) => set.coins.includes(t.coin_id));
    const got = new Set(
      slice.map((t) =>
        batchKey(t.coin_id, t.market.identifier, t.target_coin_id ?? ""),
      ),
    );
    const depth = new Set(
      slice
        .filter(
          (t) =>
            t.cost_to_move_up_usd != null && t.cost_to_move_down_usd != null,
        )
        .map((t) =>
          batchKey(t.coin_id, t.market.identifier, t.target_coin_id ?? ""),
        ),
    );
    if ((set.depthKeys ?? []).some((k: string) => !depth.has(k))) continue;
    if (!set.keys.every((k: string) => got.has(k))) continue;
    const fp = r.id === row.id ? fingerprint : r.schedule.fingerprint;
    if (fp)
      packets.set(r.id, {
        observed,
        rows: slice,
        fingerprint: fp,
        pages: r.id === row.id ? pages : 0,
        partial: false,
        shared: true,
      });
  }
  await db.begin(async (tx) => {
    await p.verifyLease(tx);
    for (const [id, packet] of packets)
      await tx`insert into rwabit.control(id,data) values(${"cex-batch:" + id},${JSON.stringify(packet)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    await tx`insert into rwabit.control(id,data) values('cex-last-batch',${JSON.stringify({ assets: group.length, satisfied: packets.size, requests: pages, estimatedAvoided: packets.size - pages })}::text::jsonb) on conflict(id) do update set at=now(),data=excluded.data`;
  });
  if (packets.size < group.length) await cooldown();
  return packets.get(row.id) ?? null;
}
