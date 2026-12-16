import type { Sql } from "postgres";
import { usable } from "../lib/domain";
import type { Leg, Token } from "../lib/model";
import type { Provider } from "./budget";
import { savePoolHints, type PoolProof } from "./dex";
import { tradeCache, tradesOf } from "./dex-trades";
import { safeReason } from "./errors";
import { stagingTicker, tickerPool, type Registry } from "./normalize";
import { stableMints } from "./quotes";

export async function tickerPoolHints(
  db: Sql,
  p: Provider,
  asset: string,
  tokens: Token[],
  proofs: PoolProof[],
  rows: unknown[],
  registry: Registry,
) {
  for (const token of tokens) {
    const found = rows.flatMap((raw) => {
      const t = stagingTicker(raw);
      if (
        !t ||
        t.coin_id !== token.id ||
        registry[t.market.identifier]?.kind !== "DEX" ||
        (t.base !== token.mint && t.base !== token.mint.toUpperCase())
      )
        return [];
      const quote = Object.entries(stableMints).find(
        ([id, q]) =>
          (!t.target_coin_id || t.target_coin_id === id) &&
          (t.target === q.mint || t.target === q.mint.toUpperCase()),
      );
      const pool = tickerPool(t.trade_url, t.market.identifier);
      return quote && pool && !proofs.some((r) => r.pool === pool)
        ? [{ pool, quoteId: quote[0], dex: t.market.identifier }]
        : [];
    });
    if (found.length) await savePoolHints(db, p, asset, token, found);
  }
}

const minute = 60000;
type TradeRecord = {
  asset: string;
  coin: string;
  issuer: string;
  body: unknown;
  observed: string;
  next: number;
};
// The database remains the shared cache. Reuse an immutable response locally only
// through its existing deadline, and bound memory on the small worker instance.
const localTrades = new WeakMap<
  Sql,
  Map<string, { data: TradeRecord; until: number }>
>();
const maxTradeEntries = 32;
const maxTradeBytes = 128 * 1024;
function rememberTrade(
  db: Sql,
  key: string,
  data: TradeRecord,
  savedAt: number,
) {
  if (Buffer.byteLength(JSON.stringify(data)) > maxTradeBytes) return;
  let cache = localTrades.get(db);
  if (!cache) localTrades.set(db, (cache = new Map()));
  cache.delete(key);
  cache.set(key, { data, until: Math.min(data.next, savedAt + 10 * minute) });
  while (cache.size > maxTradeEntries) cache.delete(cache.keys().next().value!);
}

async function savedTrades(db: Sql, keys: string[], now: number) {
  const records = new Map<string, TradeRecord>();
  const cache = localTrades.get(db);
  for (const [key, entry] of cache ?? []) {
    if (entry.until <= now) cache!.delete(key);
    else if (keys.includes(key)) records.set(key, entry.data);
  }
  const missing = keys.filter((key) => !records.has(key));
  if (missing.length) {
    // Expired bodies cannot be reused; do not transfer up to 128 KiB per token
    // just to learn that its existing deadline has passed.
    const rows = await db<{ id: string; data: TradeRecord; savedAt: number }[]>`
      select id,data,extract(epoch from at)*1000 as "savedAt" from rwabit.control
      where id=any(${db.array(missing)}::text[]) and at>now()-interval '10 minutes'
        and (data->>'next')::numeric>${now}`;
    for (const row of rows) {
      records.set(row.id, row.data);
      rememberTrade(db, row.id, row.data, Number(row.savedAt));
    }
  }
  return records;
}
const sameToken = (a: Leg, p: PoolProof) =>
  a.mint === p.base &&
  a.coin === p.coin &&
  a.issuer === p.issuer &&
  a.asset === p.asset &&
  a.quoteId === p.quoteId;

function recentActivity(pool: PoolProof, now: number) {
  if (
    pool.lastTradeAt !== undefined &&
    pool.lastTradeAt >= now - 15 * minute &&
    pool.lastTradeAt <= now + 30000
  )
    return true;
  const observed = pool.stateObserved ?? 0;
  return (
    observed <= now && now - observed < 5 * minute && (pool.trades15m ?? 0) > 0
  );
}

export function needsDexTrade(
  legs: Leg[],
  proofs: PoolProof[],
  token: Token,
  now: number,
) {
  const offered = proofs.filter(
    (p) =>
      p.base === token.mint && p.coin === token.id && p.issuer === token.issuer,
  );
  const usableLegs = legs.filter((l) => usable(l, now));
  return offered.some((pool) => {
    if (!recentActivity(pool, now)) return false;
    const already = usableLegs.find(
      (l) => sameToken(l, pool) && l.family === pool.family,
    );
    const peer = usableLegs.filter(
      (l) => sameToken(l, pool) && l.family !== pool.family,
    );
    const possibleDexPeer = offered.some(
      (p) =>
        p.quote === pool.quote &&
        p.family !== pool.family &&
        recentActivity(p, now),
    );
    if (!peer.length && !possibleDexPeer) return false;
    if (!already) return true;
    return (
      peer.length > 0 &&
      peer.every(
        (l) => Math.abs(Date.parse(l.at) - Date.parse(already.at)) > 5 * minute,
      )
    );
  });
}

export async function refreshDexTrades(
  db: Sql,
  p: Provider,
  asset: string,
  tokens: Token[],
  proofs: PoolProof[],
  legs: Leg[],
  interval: number,
) {
  const result = { legs, requests: 0, trades: 0, hints: 0 };
  const now = Date.now();
  const candidates = tokens.filter((t) => needsDexTrade(legs, proofs, t, now));
  if (!candidates.length) return result;
  const keys = candidates.map((t) => "dex-trades:" + t.mint);
  const records = await savedTrades(db, keys, now);
  const selected = new Map(legs.map((leg) => [leg.id, leg]));
  for (const [i, token] of candidates.entries()) {
    const key = keys[i];
    const existing = records.get(key);
    const matches =
      existing?.asset === asset &&
      existing.coin === token.id &&
      existing.issuer === token.issuer;
    if (!(matches && existing.next > now) && result.requests) continue;
    let observed: string, body: unknown;
    try {
      if (matches && existing.next > now) {
        observed = existing.observed;
        body = existing.body;
      } else {
        result.requests++;
        body = tradeCache(
          await p.get(
            "/onchain/networks/solana/tokens/" +
              token.mint +
              "/trades?trading_period=1d&include_anomalous=false&per_page=100",
          ),
        );
        observed = new Date().toISOString();
      }
      const trades = tradesOf(
        body,
        asset,
        token,
        proofs,
        observed,
        interval,
        new Date().toISOString(),
      );
      if (!matches || existing.next <= now) {
        const entry = {
          asset,
          coin: token.id,
          issuer: token.issuer,
          body,
          observed,
          next: Date.now() + (trades.legs.length ? minute : 5 * minute),
        };
        const payload = JSON.stringify(entry);
        await db.begin(async (tx) => {
          await p.verifyLease(tx);
          if (Buffer.byteLength(payload) <= maxTradeBytes)
            await tx`insert into rwabit.control(id,data) values(${key},${payload}::text::jsonb)
              on conflict(id) do update set data=excluded.data,at=now()`;
        });
        rememberTrade(db, key, entry, Date.now());
      }
      await savePoolHints(db, p, asset, token, trades.hints);
      result.hints += trades.hints.length;
      for (const leg of trades.legs) {
        const prior = selected.get(leg.id);
        if (!usable(leg) || (prior && usable(prior) && prior.at >= leg.at))
          continue;
        selected.set(leg.id, leg);
        result.trades++;
      }
    } catch (error) {
      if (p.blocked || safeReason(error) === "Worker lease lost") throw error;
    }
  }
  return { ...result, legs: [...selected.values()] };
}
