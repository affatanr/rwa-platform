import { refreshDexTrades, tickerPoolHints } from "./dex-market";
import { dexRegistry, refreshIfDue } from "./control-cache";
import { localHistoryMarket } from "../db/market-history";
import { batchCoverage, sharedCex } from "./cex-batch";
import { assetProofs, dexMaintenance } from "./dex";
import type { Sql } from "postgres";
import { claimDue, announceDiscovery, recordMinute } from "./queue";
import { AssetScanError, safeReason } from "./errors";
import { issuerFacility } from "../lib/venues";

import { idFor } from "../lib/domain";
import { z } from "zod";
import { applyUnits, reviewedUnits } from "./units";
import { billingPeriod, recurringDeadline, evidenceCadence } from "./schedule";
import { Provider } from "./budget";
import {
  assetsOf,
  tokensOf,
  legsOf,
  aliasCache,
  coverageCounters,
  https,
  isTicker,
  stagingTicker,
  type Registry,
} from "./normalize";
import { pairs, usable } from "../lib/domain";
import { storageHealth } from "../db/policy";
import { observation, rebalance } from "./ranking";
import { refreshDirectory } from "./directory";
import {
  activeDirectory,
  eligibleProduct,
  supportedIssuers,
} from "./eligibility";
import { scheduledMaintenance } from "../db/maintenance";
import type { Asset, Token, Leg } from "../lib/model";
const tag = (v: unknown) => JSON.stringify(v);
const day = 86400000;
async function catalog(db: Sql, p: Provider) {
  await refreshIfDue(db, "catalog-listed-v2", day, async () => {
    const index = assetsOf(await p.get("/rwas/list"));
    if (!index.length) throw Error("Empty verified catalog");
    const catalog = new Map(index.map((asset) => [asset.id, asset]));
    const seenPages = new Set<string>();

    for (let page = 1; page <= 100; page++) {
      const body = await p.get(
        "/rwas/markets?asset_type=stock&per_page=250&order=market_cap_desc&page=" +
          page,
      );
      const assets = assetsOf(body);
      if (!Array.isArray(body) || body.length > 250)
        throw Error("Incomplete catalog");
      const signature = idFor(...body.map((r) => String(r.id)));
      if (seenPages.has(signature)) throw Error("Incomplete catalog");
      seenPages.add(signature);
      for (const a of assets) {
        const identity = catalog.get(a.id);
        if (
          identity?.symbol === a.symbol &&
          identity.listing?.security === a.listing?.security
        )
          catalog.set(a.id, a);
      }
      if (Array.isArray(body) && body.length < 250) break;
      if (page === 100) throw Error("Incomplete catalog");
    }
    await db.begin(async (tx) => {
      await p.verifyLease(tx);
      const [prior] =
        await tx`select count(*)::int n from rwabit.asset where data?'listing'`;
      if (prior.n > 50 && catalog.size < prior.n * 0.8)
        throw Error("Incomplete catalog");
      const records = [...catalog.values()];
      if (records.length)
        await tx`insert into rwabit.asset(id,name,symbol,data,tier)
       select d->>'id',d->>'name',d->>'symbol',d,4 from jsonb_array_elements(${tag(records)}::text::jsonb) d
       on conflict(id) do update set name=excluded.name,symbol=excluded.symbol,data=excluded.data`;
      await tx`update rwabit.asset set verified=false,data=data-'listing' where data?'listing' and not(id=any(${tx.array([...catalog.keys()])}::text[]))`;
    });
    return catalog.size;
  });
}
type IssuerInventory = Record<string, Record<string, string>>;
async function issuerDirectory(db: Sql, p: Provider) {
  await refreshIfDue(db, "issuer-directory-v1", day, async () => {
    const list = z
      .array(z.object({ id: z.string(), name: z.string() }))
      .min(1)
      .parse(await p.get("/rwas/issuers/list"));
    const supported = list.filter((issuer) =>
      supportedIssuers.includes(issuer.id),
    );
    if (
      !supported.length ||
      new Set(supported.map((i) => i.id)).size !== supported.length
    )
      throw Error("Incomplete issuer directory");
    const inventory: IssuerInventory = Object.create(null);
    for (const issuer of supported) {
      const info = z
        .object({
          id: z.literal(issuer.id),
          tokens: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              platforms: z.object({ solana: z.string().nullish() }).nullish(),
            }),
          ),
        })
        .parse(
          await p.get(
            "/rwas/issuers/" + encodeURIComponent(issuer.id) + "?tokens=true",
          ),
        );
      const entries = info.tokens.filter(
        (t) => t.platforms?.solana && eligibleProduct(issuer.id, t.id, t.name),
      );
      if (new Set(entries.map((t) => t.id)).size !== entries.length)
        throw Error("Incomplete issuer directory");
      inventory[issuer.id] = Object.fromEntries(
        entries.map((t) => [t.id, t.platforms!.solana!]),
      );
    }
    return inventory;
  });
}
async function maintainCatalog(db: Sql, p: Provider, issuers: boolean) {
  if (Date.parse(activeDirectory().asOf) + 14 * day <= Date.now()) return;
  const [retry] =
    await db`select 1 from rwabit.control where id='catalog-refresh-retry' and at>now()-interval '1 hour'`;
  if (retry) return;
  try {
    await catalog(db, p);
    if (issuers) await issuerDirectory(db, p);
  } catch (error) {
    const reason = safeReason(error);
    if (p.blocked || reason === "Worker lease lost") throw error;
    await db`insert into rwabit.control(id,data) values('catalog-refresh-retry',${tag({ reason })}::text::jsonb)
      on conflict(id) do update set data=excluded.data,at=now()`;
    console.info("Catalog refresh deferred", reason);
  }
}
const dexSchema = z.object({
  links: z.object({ next: z.string().nullable() }),
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ name: z.string() }) }),
  ),
});
type VenueProof = { kind: "CEX" | null; host?: string };
// Other slots may already have read the same list of missing keys. Coalesce
// the whole verification including its durable write, never ticker data.
const recentVenues = new WeakMap<
  Provider,
  Map<string, { until: number; proof: Promise<VenueProof> }>
>();
async function verifyVenue(db: Sql, p: Provider, id: string) {
  let cache = recentVenues.get(p);
  if (!cache) recentVenues.set(p, (cache = new Map()));
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.proof;
  const proof = (async () => {
    let venue: VenueProof;
    try {
      const e = z
        .object({ centralized: z.boolean(), url: z.string().nullish() })
        .parse(
          await p.get(
            "/exchanges/" +
              encodeURIComponent(id) +
              "?dex_pair_format=contract_address",
          ),
        );
      const url = https(e.url);
      venue = {
        kind: e.centralized ? "CEX" : null,
        host: url ? new URL(url).hostname.replace(/^www\./, "") : undefined,
      };
    } catch (error) {
      if (safeReason(error) !== "Provider HTTP 404") throw error;
      venue = { kind: null };
    }
    await db`insert into rwabit.control(id,data) values(${"venue:" + id},${tag(venue)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;

    return venue;
  })();
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(id, { until: Date.now() + 300000, proof });
  try {
    return await proof;
  } catch (e) {
    if (cache.get(id)?.proof === proof) cache.delete(id);
    throw e;
  }
}
async function registry(
  db: Sql,
  p: Provider,
  rows: unknown[],
  tokens: Token[],
) {
  const result: Registry = Object.create(null);
  const dex = await dexRegistry(db, day * 7, async () => {
    const map: Record<string, string> = Object.create(null);
    for (let page = 1; page <= 10; page++) {
      const r = dexSchema.parse(
        await p.get("/onchain/networks/solana/dexes?page=" + page),
      );
      const count = Object.keys(map).length;
      for (const d of r.data) map[d.id] = d.attributes.name;
      if (r.links.next === null) break;
      if (
        Object.keys(map).length === count ||
        page === 10 ||
        Number(new URL(r.links.next).searchParams.get("page")) !== page + 1
      )
        throw Error("Incomplete DEX registry");
    }
    return map;
  });
  const ids = new Set<string>();
  for (const row of rows) {
    const t = stagingTicker(row);
    if (!t) continue;
    const id = t.market.identifier;
    if (id === issuerFacility) continue;
    if (Object.hasOwn(dex, id)) {
      result[id] = { kind: "DEX" };
      continue;
    }
    if (tokens.some((token) => token.id === t.coin_id)) ids.add(id);
  }
  let known = recentVenues.get(p);
  if (!known) recentVenues.set(p, (known = new Map()));
  for (const id of ids) {
    const hit = known.get(id);
    if (!hit || hit.until <= Date.now()) continue;
    const proof = await hit.proof.catch(() => null);
    if (!proof) continue;
    if (proof.kind) result[id] = { kind: proof.kind, host: proof.host };
    ids.delete(id);
  }
  const keys = [...ids].map((id) => "venue:" + id);
  const saved = keys.length
    ? await db`select id,data,at from rwabit.control where id=any(${db.array(keys)}::text[]) and at>now()-interval '1 day'`
    : [];
  const deferred: number[] = [];
  for (const row of saved) {
    const id = row.id.slice(6);
    if (row.data?.retryAt) {
      if (row.data.retryAt > Date.now()) {
        ids.delete(id);
        deferred.push(row.data.retryAt);
      }
      continue;
    }
    ids.delete(id);
    if (row.data?.kind === "CEX") result[id] = row.data;
    if (row.data?.kind === "CEX" || row.data?.kind === null) {
      if (known.size >= 128) known.delete(known.keys().next().value!);
      known.set(id, {
        until: Math.min(Date.now() + 300000, new Date(row.at).getTime() + day),
        proof: Promise.resolve(row.data),
      });
    }
  }
  const previouslyDeferred = deferred.length;
  const unknown = [...ids].sort();
  let verified = 0,
    reason = "";
  for (const id of unknown.slice(0, 10)) {
    try {
      const venue = await verifyVenue(db, p, id);
      if (venue.kind) result[id] = { kind: venue.kind, host: venue.host };
      verified++;
    } catch (error) {
      reason = safeReason(error);
      if (
        reason === "Provider response failed validation" ||
        reason === "Provider HTTP 400"
      ) {
        const retryAt = Date.now() + 60000;
        await db`insert into rwabit.control(id,data) values(${"venue:" + id},${tag({ retryAt })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
        deferred.push(retryAt);
        continue;
      }
      break;
    }
  }
  const pending = previouslyDeferred + unknown.length - verified;
  return {
    result,
    pending,
    reason:
      reason || (previouslyDeferred ? "Venue metadata awaiting retry" : ""),
    retrySeconds:
      pending && pending === deferred.length
        ? Math.max(10, Math.ceil((Math.min(...deferred) - Date.now()) / 1000))
        : 10,
  };
}
async function reconcile(db: Sql, p: Provider) {
  await refreshIfDue(
    db,
    "quota-sync:" + billingPeriod().key,
    1800000,
    async () => {
      await p.get("/key");
      return true;
    },
  );
}
export async function dexStep(db: Sql, p: Provider) {
  const health = await storageHealth(db);
  if (health.pauseHistory) throw Error("Persistence unavailable");
  await reconcile(db, p);
  const plan = await rebalance(db);
  if (!plan.regular) throw Error("Service headroom exhausted");
  return Boolean(await dexMaintenance(db, p));
}
export async function cycle(db: Sql, p: Provider, allowBackfill = false) {
  const [pause] = await db`select data from rwabit.control where id='backoff'`;
  if (pause && Number(pause.data) > Date.now())
    throw Error("Provider cooling down");
  const health = await storageHealth(db);
  const pressure = health.mode;
  await scheduledMaintenance(db, pressure === "normal" ? day : 600000);
  if (allowBackfill) await refreshDirectory(db);
  await reconcile(db, p);
  const [priority] = allowBackfill
    ? await db`select 1 from rwabit.eligible_asset where tier<=1 and due<=now()+interval '15 seconds' limit 1`
    : [];
  if (!priority) await maintainCatalog(db, p, allowBackfill);
  const plan = await rebalance(db);
  if (!plan.regular) return false;
  return runScan(db, p, plan.intervals, health, allowBackfill);
}

export async function planWork(db: Sql, p: Provider) {
  const [pause] = await db`select data from rwabit.control where id='backoff'`;
  if (pause && Number(pause.data) > Date.now())
    throw Error("Provider cooling down");
  const health = await storageHealth(db);
  await reconcile(db, p);
  const plan = await rebalance(db);
  return { health, plan };
}
export async function upkeep(db: Sql, p: Provider, normal: boolean) {
  await scheduledMaintenance(db, normal ? day : 600000);
  await refreshDirectory(db);
  await maintainCatalog(db, p, true);
}
export async function runDex(db: Sql, p: Provider, discovery = true) {
  const backgroundStarted = Date.now(),
    attempts = p.jobAttempts;
  try {
    const result = await dexMaintenance(db, p, discovery);
    if (result) {
      const requests = p.jobAttempts - attempts;
      const endpoint = {
        category: "dexCategoryRequests",
        tokens: "dexTokenBatchRequests",
        pools: "dexPoolBatchRequests",
        deep: "dexDeepRequests",
      }[result.operation];
      await recordMinute(db, {
        dexJobs: 1,
        dexMs: Date.now() - backgroundStarted,
        dexCompleted: result.completed,
        dexItems:
          result.operation === "tokens" || result.operation === "pools"
            ? result.requested
            : 0,
        dexReturned:
          result.operation === "tokens" || result.operation === "pools"
            ? result.returned
            : 0,
        [endpoint]: requests,
        dexPartial: result.partial ?? 0,
        dexDiscovered: result.discovered ?? 0,
        dbBatchOperations: 1,
      });
      return true;
    }
  } catch (error) {
    await recordMinute(db, {
      dexMs: Date.now() - backgroundStarted,
      dexFailures: 1,
    });
    if (p.blocked || safeReason(error) !== "Service headroom exhausted")
      throw error;
  }

  return false;
}
export async function runScan(
  db: Sql,
  p: Provider,
  intervals: number[],
  health: Awaited<ReturnType<typeof storageHealth>>,
  allowBackfill: boolean,
  recovery: string[] = [],
  busy?: (change: number) => void,
  claim = claimDue,
) {
  const cycleStart = Date.now(),
    cycleAttempts = p.jobAttempts;
  const row = await claim(db, recovery);
  if (!row) return false;
  busy?.(1);
  const initial = !(
    row.schedule?.firstInspected ||
    row.schedule?.markets !== undefined ||
    (row.mapped && row.tokens.length === 0)
  );
  const started = Date.now(),
    delay = Math.max(0, started - new Date(row.scheduled).getTime());
  let diagnostics: Record<string, number> = {};
  let success = 0,
    completed = 0,
    partialJob = 0;
  try {
    const result = await scanAsset(
      db,
      p,
      row,
      intervals,
      health,
      allowBackfill,
    );
    diagnostics = result.diagnostics ?? {};
    success = Number(!result.partial);
    partialJob = result.partial ? 1 : 0;
    completed = initial && !result.partial ? 1 : 0;
    if (completed) await announceDiscovery(db);
    return true;
  } catch (error) {
    partialJob = 1;
    if (error instanceof AssetScanError) throw error;
    await db`update rwabit.asset set partial=true,schedule=(coalesce(schedule,'{}')-'claimedDue')||jsonb_build_object('retry','failed','error',${safeReason(error)}::text) where id=${row.id}`;
    await db`insert into rwabit.scan(asset,pages,partial,outcome) values(${row.id},0,true,'asset failed')`;
    throw new AssetScanError(safeReason(error));
  } finally {
    busy?.(-1);
    await recordMinute(db, {
      recoveryJobs: Number(!!row.recovery),
      ...diagnostics,
      [row.lane + "Starts"]: 1,
      [row.lane + "DelayMs"]: delay,
      [row.lane + "MaxDelayMs"]: delay,
      recurringCompleted: initial ? 0 : success,
      jobs: 1,
      successful: success,
      firstJobs: Number(initial),
      recurringJobs: Number(!initial),
      firstCompleted: completed,
      partial: partialJob,
      durationMs: Date.now() - cycleStart,
      delayMs: delay,
      maxDelayMs: delay,
      onTimeJobs: Number(delay <= 5000),
      lateJobs: Number(delay > 5000),
      priorityLateJobs: Number(row.lane === "priority" && delay > 5000),
      priorityOnTimeJobs: Number(row.lane === "priority" && delay <= 5000),
      retries: Number(Boolean(row.schedule?.retry)),
      attempts: p.jobAttempts - cycleAttempts,
    });
  }
}
async function scanAsset(
  db: Sql,
  p: Provider,
  row: import("postgres").Row,
  intervals: number[],
  health: Awaited<ReturnType<typeof storageHealth>>,
  withDexTrades: boolean,
) {
  const started = Date.now();
  const a = row.data as Asset;
  let tokens = row.tokens as Token[];
  const path = "/rwas/" + encodeURIComponent(a.id);
  const mapAge = row.mapped
    ? Date.now() - new Date(row.mapped).getTime()
    : Infinity;
  // Validate every issuer → coin → mint binding inside PostgreSQL. A
  // missing directory, missing entry or a single mismatch forces a remap.
  const bulkConfirmed =
    row.verified &&
    tokens.length &&
    mapAge > day &&
    mapAge < 7 * day &&
    (
      await db`select 1 from rwabit.control c
      where id='issuer-directory-v1' and at>now()-interval '7 days'
      and not exists (select from jsonb_array_elements(${tag(tokens)}::text::jsonb) t
        where t->>'mint' is null or c.data->(t->>'issuer')->(t->>'id') is distinct from t->'mint')`
    ).length > 0;
  if (
    (!row.verified && tokens.length > 0) ||
    (mapAge > day && !bulkConfirmed)
  ) {
    tokens = applyUnits(
      a.id,
      tokensOf(await p.get(path + "?tokens=true"), a.id),
      reviewedUnits,
    );
    await db.begin(async (tx) => {
      await p.verifyLease(tx);
      await tx`update rwabit.asset set tokens=${tag(tokens)}::text::jsonb,verified=${tokens.length > 0},mapped=now() where id=${a.id}`;
    });
  }
  if (!tokens.length) {
    await db.begin(async (tx) => {
      await p.verifyLease(tx);
      await tx`insert into rwabit.scan(asset,pages,partial,outcome) values(${a.id},0,false,'no eligible product')`;
      await tx`update rwabit.asset set due=now()+interval '14 days',partial=false,schedule=(coalesce(schedule,'{}')-'retry'-'error'-'claimedDue')||jsonb_build_object('firstInspected',coalesce(schedule->>'firstInspected',now()::text)) where id=${a.id}`;
    });
    return { partial: false };
  }
  const interval = row.schedule?.assigned ? intervals[row.tier] : 120;
  const sourceCadence = evidenceCadence(row.tier, interval);
  const key = "venue-stage:" + a.id;
  const fingerprint = idFor(
    ...tokens.map((t) => [t.id, t.mint, t.issuer, t.symbol].join("|")).sort(),
  );
  const [stored] = row.schedule?.retry
    ? await db`select data from rwabit.control where id=${key} and at>now()-interval '5 minutes'`
    : [];
  const proofs = await assetProofs(db, a.id);
  const aliases = aliasCache(proofs, tokens, row.schedule?.aliases);
  const previousDex = row.schedule?.dexTicker;
  const dexCurrent =
    !proofs.length ||
    (previousDex?.fingerprint === fingerprint &&
      previousDex.revision === aliases.revision &&
      previousDex.reuseUntil > Date.now());
  const stage =
    stored?.data?.fingerprint === fingerprint &&
    Date.parse(stored.data.observed) > Date.now() - 300000
      ? stored.data
      : await sharedCex(db, p, row, fingerprint, dexCurrent);
  const rows: unknown[] = [...(stage?.rows || [])];
  const observed: string = stage?.observed || new Date().toISOString();
  let malformed = false;
  let pageFailure: string | null = null;
  const pageKeys = new Set<string>();
  const allMarkets = !stage || (stage.shared && (stage.partial || !dexCurrent));
  let partial = true,
    fullPages = 0,
    pages = stage?.pages ?? 0;
  if (allMarkets) {
    try {
      for (let page = 1; page <= 25; page++) {
        const t = z
          .object({
            tickers: z.array(z.unknown()),
            links: z.object({ next: z.string().nullable() }).optional(),
          })
          .parse(
            await p.get(
              path +
                "/tickers?order=volume_desc&dex_pair_format=contract_address&depth=true&page=" +
                page,
            ),
          );
        pages++;
        fullPages++;
        if (t.tickers.length === 100) {
          const signature = JSON.stringify(t.tickers);
          if (pageKeys.has(signature)) throw Error("Repeated ticker page");
          pageKeys.add(signature);
        }
        malformed ||= t.tickers.some((row) => !isTicker(row));
        rows.push(...t.tickers);
        if (t.links ? t.links.next === null : t.tickers.length < 100) {
          partial = false;
          break;
        }
      }
    } catch (error) {
      if (p.blocked || (!stage && !rows.some(isTicker))) throw error;
      partial = true;
      pageFailure = safeReason(error);
    }
  }
  partial = allMarkets ? partial || malformed : Boolean(stage?.partial);
  const sourceTimes = new Map<unknown, string>();
  if (stage?.times)
    rows.forEach((raw, i) => {
      if (stage.times[i]) sourceTimes.set(raw, stage.times[i]);
    });
  if (!allMarkets && stage?.shared && proofs.length && dexCurrent) {
    // Fetch the staged DEX body only when this scan actually reuses it.
    const [saved] =
      await db`select schedule->'dexTicker' as packet from rwabit.asset where id=${row.id}`;
    const packet = saved?.packet;
    if (
      !packet ||
      packet.fingerprint !== fingerprint ||
      packet.revision !== aliases.revision ||
      packet.observed !== previousDex.observed ||
      packet.reuseUntil <= Date.now()
    )
      partial = true;
    else
      for (const [i, raw] of (packet.rows ?? []).entries()) {
        rows.push(raw);
        sourceTimes.set(raw, packet.times?.[i] ?? packet.observed);
      }
  }
  let fallbackRequests = 0;
  // A verified pool supplies identity evidence. Only ticker responses supply last trades.
  if (allMarkets && !partial && !withDexTrades) {
    const missingTokens = tokens.filter((t) =>
      proofs.some(
        (p) =>
          p.coin === t.id &&
          !rows.some((raw) => {
            const r = stagingTicker(raw);
            return (
              r?.coin_id === t.id &&
              r.market.identifier === p.dex &&
              r.target_coin_id === p.quoteId
            );
          }),
      ),
    );
    for (const token of missingTokens) {
      const key = "coin-fallback:" + token.id;
      const [last] =
        await db`select at,data from rwabit.control where id=${key} and at>now()-(case when jsonb_array_length(data->'rows')>0 then 60 else 300 end)*interval '1 second'`;
      if (
        last &&
        Array.isArray(last.data.rows) &&
        last.data.mint === token.mint
      ) {
        for (const raw of last.data.rows) {
          rows.push(raw);
          sourceTimes.set(raw, last.data.observed);
        }
        if (!last.data.complete) partial = true;
        continue;
      }
      if (fallbackRequests >= 5) {
        partial = true;
        continue;
      }
      try {
        let complete = false,
          valid = true;
        const start = rows.length;
        for (let page = 1; page <= 5 && fallbackRequests < 5; page++) {
          const feed = z
            .object({ tickers: z.array(z.unknown()) })
            .parse(
              await p.get(
                "/coins/" +
                  encodeURIComponent(token.id) +
                  "/tickers?dex_pair_format=contract_address&exchange_ids=" +
                  encodeURIComponent(
                    [
                      ...new Set(
                        proofs
                          .filter((v) => v.coin === token.id)
                          .map((v) => v.dex),
                      ),
                    ].join(","),
                  ) +
                  "&page=" +
                  page,
              ),
            );
          pages++;
          fallbackRequests++;
          if (feed.tickers.some((t) => !isTicker(t))) {
            partial = true;
            valid = false;
          }
          rows.push(
            ...feed.tickers.filter((raw) => {
              const t = stagingTicker(raw);
              return (
                t?.coin_id === token.id &&
                proofs.some(
                  (v) => v.coin === token.id && v.dex === t.market.identifier,
                )
              );
            }),
          );
          if (feed.tickers.length < 100) {
            complete = true;
            break;
          }
        }
        if (!complete || rows.length - start > 100) partial = true;
        await db`insert into rwabit.control(id,data) values(${key},${tag({ mint: token.mint, observed, complete: complete && valid && rows.length - start <= 100, rows: rows.slice(start, start + 100) })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
      } catch {
        partial = true;
        break;
      }
    }
  }
  const tickerPartial = partial;
  const reg = await registry(db, p, rows, tokens);
  partial ||= reg.pending > 0;
  const now = observed;
  const diagnostics = {
    ...coverageCounters(),
    ...(stage?.diagnostics ?? {}),
    fallbackRequests,
    dexTradeRequests: 0,
    dexTradeMarkets: 0,
    dexTradeHints: 0,
  };
  let legs = legsOf(
    rows,
    a.id,
    tokens,
    reg.result,
    observed,
    sourceCadence,
    diagnostics,
    proofs,
    aliases,
    sourceTimes,
  );
  if (withDexTrades && !health.pauseHistory) {
    await tickerPoolHints(db, p, a.id, tokens, proofs, rows, reg.result);
    if (!pageFailure) {
      const result = await refreshDexTrades(
        db,
        p,
        a.id,
        tokens,
        proofs,
        legs,
        sourceCadence,
      );
      legs = result.legs;
      diagnostics.dexTradeRequests = result.requests;
      diagnostics.dexTradeMarkets = result.trades;
      diagnostics.dexTradeHints = result.hints;
    }
  }
  // Existing venue-level market IDs keep their original binding for old
  // watchlists. New, distinct verified pools must never share these IDs.
  if (legs.some((l) => l.pool)) {
    const candidates = legs
      .filter((l) => l.pool)
      .map((l) => idFor(l.asset, l.coin, l.mint, l.venue, "v2", l.quoteId!));
    const legacy =
      await db`select id,data->>'pool' pool from rwabit.market where asset=${a.id} and data->>'kind'='DEX' and id=any(${db.array(candidates)}::text[])`;
    for (const l of legs)
      if (l.pool) {
        const old = idFor(l.asset, l.coin, l.mint, l.venue, "v2", l.quoteId!);
        if (legacy.some((r) => r.id === old && r.pool === l.pool)) l.id = old;
      }
  }
  const ranked = legs.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 256);
  if (ranked.length < legs.length) partial = true;
  const comparable = pairs(a, ranked, partial, Date.now(), 0).filter(
    (r) => r.mode === "exchange",
  );
  const opportunities = comparable
    .filter((r) => Number(r.spread) >= 0.25)
    .sort((a, b) => Number(b.spread) - Number(a.spread));
  if (opportunities.length > 300) {
    opportunities.length = 300;
    partial = true;
    for (const r of opportunities) r.partial = true;
  }
  // Keep a verified pair in the recurring queue when its two identified markets
  // still exist but a source timestamp has expired. Only fresh pairs supply a score.
  const checkTime = Date.now();
  const expired = (l: Leg) =>
    !l.flag &&
    (checkTime - Date.parse(l.at) > 900000 ||
      checkTime - Date.parse(l.observed) > Math.max(300000, 2000 * l.interval));
  const witness = comparable.find((r) => r.mode === "exchange");
  let pairWitness: string[] | null = witness
    ? [witness.low.id, witness.high.id]
    : null;
  if (
    !partial &&
    !comparable.length &&
    (row.schedule?.routes || row.schedule?.pairWitness) &&
    legs.some(expired)
  ) {
    const ids = legs.map((l) => l.id);
    const prior = row.schedule.pairWitness;
    let known =
      Array.isArray(prior) && prior.every((id) => ids.includes(id))
        ? prior
        : null;
    if (!known && ids.length >= 2) {
      const [history] =
        await db`select lower,higher from rwabit.route where asset=${a.id} and mode='exchange' and lower=any(${db.array(ids)}::text[]) and higher=any(${db.array(ids)}::text[]) order by seen desc limit 1`;
      if (history) known = [history.lower, history.higher];
    }
    const [l, h] = (known ?? []).map((id: string) =>
      legs.find((l) => l.id === id),
    );
    if (
      l &&
      h &&
      l.mint === h.mint &&
      l.coin === h.coin &&
      l.issuer === h.issuer &&
      l.quoteId === h.quoteId &&
      l.family !== h.family &&
      !l.flag &&
      !h.flag &&
      (expired(l) || expired(h))
    )
      pairWitness = [l.id, h.id];
  }
  // A verified, structurally comparable pair with old or skewed trades
  // still merits polling. It earns no public spread and no priority seat.
  if (!partial && !comparable.length && !pairWitness) {
    for (const l of ranked) {
      if (l.flag) continue;
      const peer = ranked.find(
        (h) =>
          !h.flag &&
          h.family !== l.family &&
          h.mint === l.mint &&
          h.coin === l.coin &&
          h.issuer === l.issuer &&
          h.quoteId === l.quoteId,
      );
      if (peer) {
        pairWitness = [l.id, peer.id];
        break;
      }
    }
  }
  const state = partial
    ? {}
    : {
        ...observation(legs, comparable, Date.now(), pages),
        ...(allMarkets
          ? {
              batchCoverage: batchCoverage(legs, tokens),
              fullAt: Date.parse(observed),
              fullPages,
              fingerprint,
              ...(proofs.length
                ? {
                    dexTicker: (() => {
                      const records = rows
                        .flatMap((raw) => {
                          const ticker = stagingTicker(raw);
                          return ticker &&
                            reg.result[ticker.market.identifier]?.kind === "DEX"
                            ? [
                                {
                                  ticker,
                                  observed: sourceTimes.get(raw) ?? observed,
                                },
                              ]
                            : [];
                        })
                        .slice(0, 100);
                      return {
                        fingerprint,
                        revision: aliases.revision,
                        reuseUntil:
                          Date.parse(observed) +
                          1000 *
                            Math.min(
                              240,
                              comparable.some(
                                (route) =>
                                  route.low.kind === "DEX" ||
                                  route.high.kind === "DEX",
                              )
                                ? interval
                                : Math.max(120, interval),
                            ),
                        observed,
                        rows: records.map((r) => r.ticker),
                        times: records.map((r) => r.observed),
                      };
                    })(),
                  }
                : {}),
            }
          : !stage?.shared
            ? { batchCoverage: batchCoverage(legs, tokens), fingerprint }
            : {}),
        dexRejections: diagnostics,
        pairWitness,
        awaitingFreshPair: !comparable.length && pairWitness !== null,
        priorSpread: row.schedule?.spread ?? null,
        priorMarkets: row.schedule?.markets ?? 0,
      };
  await db.begin(async (tx) => {
    await p.verifyLease(tx);
    if (reg.pending && !stage && !health.pauseHistory) {
      const payload = tag({
        fingerprint,
        observed,
        pages,
        partial: tickerPartial,
        rows: rows.map(stagingTicker).filter(Boolean),
        times: rows.filter(isTicker).map((r) => sourceTimes.get(r) ?? observed),
      });
      await tx`delete from rwabit.control where id in (select id from rwabit.control where id like 'venue-stage:%' and at<=now()-interval '5 minutes' limit 8)`;
      if (Buffer.byteLength(payload) <= 256 * 1024)
        await tx`insert into rwabit.control(id,data) select ${key},${payload}::text::jsonb where (select count(*) from rwabit.control where id like 'venue-stage:%')<8 on conflict(id) do update set data=excluded.data,at=now()`;
    } else if (!reg.pending && (stage || row.schedule?.retry === "venue"))
      await tx`delete from rwabit.control where id=${key}`;

    // postgres.js pipelines these statements in order on the same leased
    // transaction. Avoid a separate network round trip for every table.
    const writes: Promise<unknown>[] = [];
    if (legs.length) {
      // A later provider snapshot can contain an older trade. Preserve a
      // still-usable newer trade with its original observation time. Always
      // accept flag changes and new pool bindings. Market IDs already bind
      // asset, product, mint, venue and quote.
      writes.push(tx`insert into rwabit.market(id,asset,mint,venue,data,observed)
 select l->>'id',${a.id},l->>'mint',l->>'venue',l,(l->>'observed')::timestamptz from jsonb_array_elements(${tag(legs)}::text::jsonb) l
 on conflict(id) do update set data=excluded.data,observed=excluded.observed where market.observed<=excluded.observed
 and not coalesce(
   market.data->>'flag'='false' and excluded.data->>'flag'='false'
   and market.data->>'issuer'=excluded.data->>'issuer'
   and market.data->>'kind'=excluded.data->>'kind'
   and (market.data->>'pool') is not distinct from (excluded.data->>'pool')
   and (market.data->>'at')::timestamptz>(excluded.data->>'at')::timestamptz
   and (market.data->>'at')::timestamptz between now()-interval '15 minutes' and now()+interval '30 seconds'
   and market.observed>=now()-greatest(300,2*(market.data->>'interval')::int)*interval '1 second'
   and coalesce((market.data->>'fetched')::timestamptz<=now()+interval '30 seconds',true),
 false)`);
      const fresh = legs.filter((l) => usable(l));
      if (!health.pauseHistory && fresh.length)
        writes.push(tx`insert into rwabit.sample(market,at,price)
 select id,at,"nativePrice" from jsonb_to_recordset(${tag(fresh)}::text::jsonb) as l(id text,at timestamptz,"nativePrice" numeric) on conflict do nothing`);
    }
    if (opportunities.length)
      writes.push(tx`insert into rwabit.route(id,asset,mode,lower,higher,since,seen,data,spread)
 select r->>'id',${a.id},r->>'mode',r->'low'->>'id',r->'high'->>'id',${now},${now},r,(r->>'spread')::numeric from jsonb_array_elements(${tag(opportunities)}::text::jsonb) r
 on conflict(id) do update set since=case when route.closed is null
 and least((route.data->'low'->>'at')::timestamptz,(route.data->'high'->>'at')::timestamptz)>=excluded.seen-interval '15 minutes'
 and excluded.seen-route.seen<=${interval * 2}*interval '1 second' then route.since else excluded.seen end,closed=null,seen=excluded.seen,data=excluded.data,spread=excluded.spread`);
    if (!partial && comparable.length) {
      const evidence = comparable.map((r) => ({
        lo: r.low.id,
        hi: r.high.id,
        spread: r.spread,
      }));
      writes.push(tx`update rwabit.route r set closed=now(),data=r.data||jsonb_build_object('closeReason',case when e.spread<0.25 then 'below_threshold' else 'direction_reversed' end,'closingSpread',e.spread)
       from jsonb_to_recordset(${tag(evidence)}::text::jsonb) e(lo text,hi text,spread numeric)
       where r.asset=${a.id} and r.closed is null and ((r.lower=e.lo and r.higher=e.hi and e.spread<0.25) or (r.lower=e.hi and r.higher=e.lo))`);
    }
    const retry = reg.pending ? "venue" : partial ? "partial" : null;
    const next = reg.pending
      ? reg.retrySeconds
      : partial
        ? Math.min(interval, 120)
        : interval;
    const deadline = new Date(
      partial
        ? Date.now() + next * 1000
        : recurringDeadline(a.id, started, next),
    ).toISOString();
    const progress = partial
      ? {}
      : { firstInspected: row.schedule?.firstInspected || now };
    writes.push(
      tx`update rwabit.asset set schedule=(coalesce(schedule,'{}'::jsonb)-'retry'-'error'-'claimedDue')||${tag({ ...state, aliases, ...progress, ...(retry ? { retry, error: pageFailure || reg.reason || undefined } : {}) })}::text::jsonb,scanned=case when ${Boolean(pageFailure)} then scanned else ${now}::timestamptz end,partial=${partial},due=${deadline}::timestamptz where id=${a.id}`,
    );
    writes.push(
      tx`insert into rwabit.scan(asset,pages,partial,outcome) values(${a.id},${stage && !stage.shared ? 0 : pages},${partial},${pageFailure ? "page failed partial" : reg.pending ? "venue pending" : stage?.shared && !allMarkets ? "shared CEX" : "ok"})`,
    );
    await Promise.all(writes);
  });
  if (pageFailure) throw new AssetScanError(pageFailure);
  if (reg.pending)
    console.info("Venue verification pending", {
      asset: a.id,
      remaining: reg.pending,
      limit: 10,
      reason: reg.reason || "Per-cycle limit",
    });

  if (!partial && !row.schedule?.assigned && comparable.length)
    await rebalance(db, true);
  if (
    !partial &&
    legs.length &&
    (!row.schedule?.firstInspected && !row.schedule?.assigned
      ? comparable.length > 0
      : true)
  )
    await refreshIfDue(db, "chart-review:" + a.id, 21600000, async () => {
      if (await localHistoryMarket(db, a.id)) return "local";
      await refreshIfDue(db, "chart:" + a.id, 21600000, async () => {
        const r = z
          .object({
            tokenized_prices: z.array(
              z.tuple([z.number(), z.number().nonnegative()]),
            ),
          })
          .parse(await p.get(path + "/market_chart?days=7&vs_currency=usd"));
        return r.tokenized_prices.filter(
          (_, i) =>
            i % Math.max(1, Math.ceil(r.tokenized_prices.length / 500)) === 0,
        );
      });
      return "aggregate";
    }).catch((error) =>
      console.info("Chart refresh deferred", safeReason(error)),
    );
  return { partial, diagnostics };
}
