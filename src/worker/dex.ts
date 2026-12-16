import { createHash } from "node:crypto";
import { uniqueItems } from "./batch-plan";
import { safeReason } from "./errors";
import { isAddress } from "@solana/addresses";
import { z } from "zod";
import type { Sql } from "postgres";
import type { Token } from "../lib/model";
import { stableMints, venueFamily } from "./quotes";
import hints from "./dex-priority.json";
import { capabilityScope, type Provider } from "./budget";
const day = 86400000;
const relationship = z.object({
  data: z.object({ id: z.string(), type: z.string() }),
});
const poolSchema = z.object({
  id: z.string(),
  type: z.literal("pool"),
  attributes: z.object({
    address: z.string(),
    base_token_price_quote_token: z.string().nullish(),
    base_token_price_usd: z.string().nullish(),
    quote_token_price_base_token: z.string().nullish(),
    quote_token_price_usd: z.string().nullish(),
    reserve_in_usd: z.string().nullish(),
    volume_usd: z.object({ h24: z.string().nullish() }).nullish(),
    transactions: z
      .object({
        m15: z
          .object({
            buys: z.number().int().nonnegative(),
            sells: z.number().int().nonnegative(),
          })
          .nullish(),
      })
      .nullish(),
    last_trade_timestamp: z.union([z.string(), z.number()]).nullish(),
  }),
  relationships: z.object({
    base_token: relationship,
    quote_token: relationship,
    dex: relationship,
  }),
});
export type PoolProof = {
  asset: string;
  coin: string;
  issuer: string;
  base: string;
  quote: string;
  quoteId: string;
  pool: string;
  dex: string;
  family: string;
  source: string;
  verified: number;
  priceBasis: "pool-implied";
  native: string | null;
  usd: string | null;
  liquidity: string | null;
  volume: string | null;
  stateObserved?: number;
  stateDue?: number;
  trades15m?: number;
  lastTradeAt?: number;
  retryAfter?: number;
  misses?: number;
};
const includedResource = z.object({
  id: z.string(),
  type: z.string(),
  attributes: z
    .object({
      address: z.string().nullish(),
      coingecko_coin_id: z.string().nullish(),
    })
    .optional(),
});
export function poolProof(
  raw: unknown,
  asset: string,
  t: Token,
  source: string,
  now: number,
  included: z.infer<typeof includedResource>[] = [],
): PoolProof | null {
  const parsed = poolSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { attributes: a, relationships: r, id } = parsed.data;
  const inverse = r.quote_token.data.id === "solana_" + t.mint;
  const base = inverse ? r.quote_token.data : r.base_token.data;
  const quote = inverse ? r.base_token.data : r.quote_token.data;
  const q = Object.entries(stableMints).find(
    ([, v]) => quote.id === "solana_" + v.mint,
  );
  if (
    !q ||
    !isAddress(t.mint) ||
    !isAddress(a.address) ||
    id !== "solana_" + a.address ||
    base.id !== "solana_" + t.mint ||
    r.base_token.data.type !== "token" ||
    r.quote_token.data.type !== "token" ||
    r.dex.data.type !== "dex" ||
    !r.dex.data.id
  )
    return null;
  for (const entry of included) {
    if (entry.id !== r.base_token.data.id && entry.id !== r.quote_token.data.id)
      continue;
    const isBase = entry.id === base.id,
      meta = entry.attributes;
    if (
      entry.type !== "token" ||
      (meta?.address != null &&
        meta.address !== (isBase ? t.mint : q[1].mint)) ||
      (meta?.coingecko_coin_id != null &&
        meta.coingecko_coin_id !== (isBase ? t.id : q[0]))
    )
      return null;
  }
  return {
    asset,
    issuer: t.issuer,
    coin: t.id,
    base: t.mint,
    quote: q[1].mint,
    quoteId: q[0],
    pool: a.address,
    dex: r.dex.data.id,
    family: venueFamily(r.dex.data.id),
    source,
    verified: now,
    priceBasis: "pool-implied",
    native:
      (inverse
        ? a.quote_token_price_base_token
        : a.base_token_price_quote_token) ?? null,
    usd: (inverse ? a.quote_token_price_usd : a.base_token_price_usd) ?? null,
    liquidity: a.reserve_in_usd ?? null,
    volume: a.volume_usd?.h24 ?? null,
    ...(a.transactions?.m15
      ? { trades15m: a.transactions.m15.buys + a.transactions.m15.sells }
      : {}),
    ...(Number(a.last_trade_timestamp) > 0 &&
    Number(a.last_trade_timestamp) * 1000 <= now + 30000
      ? { lastTradeAt: Number(a.last_trade_timestamp) * 1000 }
      : {}),
    stateObserved: now,
    stateDue: now + 60000,
  };
}
export function resolveAlias(
  asset: string,
  t: Token,
  base: string,
  target: string,
  quoteId: string,
  venue: string,
  proofs: PoolProof[],
  now: number,
  explicitPool?: string | null,
) {
  if (quoteId && !Object.hasOwn(stableMints, quoteId)) return null;
  const match = (raw: string, mint: string) =>
    raw === mint || raw === mint.toUpperCase();
  const eligible = proofs.filter(
    (p) =>
      p.asset === asset &&
      p.coin === t.id &&
      p.issuer === t.issuer &&
      p.base === t.mint &&
      (!quoteId || p.quoteId === quoteId) &&
      Object.hasOwn(stableMints, p.quoteId) &&
      p.quote === stableMints[p.quoteId].mint &&
      p.dex === venue &&
      (!explicitPool || p.pool === explicitPool) &&
      p.verified <= now &&
      now - p.verified < 7 * day &&
      match(base, p.base) &&
      match(target, p.quote),
  );
  return eligible.length === 1 ? eligible[0] : null;
}
export const poolList = z.object({
  data: z.array(z.unknown()),
  included: z.array(includedResource).optional(),
});
const include = "include=base_token,quote_token,dex";
type ProofSnapshot = {
  rows: Map<string, { digest: string; data: PoolProof }>;
  bytes: number;
};
const proofSnapshots = new WeakMap<Sql, Map<string, ProofSnapshot>>();
const proofCacheBytes = 4 * 1024 * 1024;
const proofCacheEntries = 512;
export async function assetProofs(db: Sql, asset: string) {
  let cache = proofSnapshots.get(db);
  if (!cache) proofSnapshots.set(db, (cache = new Map()));
  const prior = cache.get(asset);
  // Always rerun the exact validity predicates: expiry, catalog conflicts and
  // pool updates must invalidate immediately. Only the response bytes are cached.
  const known = JSON.stringify(
    Object.fromEntries(
      [...(prior?.rows ?? [])].map(([id, r]) => [id, r.digest]),
    ),
  );
  const delta = await db<
    { id: string; digest: string; data: PoolProof | null }[]
  >`
    with proofs as (
      select id,data from rwabit.control where id like 'dex-pool:%' and data->>'asset'=${asset}
        and (data->>'verified')::bigint>${Date.now() - 7 * day}
        and not exists(select 1 from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t
          where upper(t->>'mint')=upper(control.data->>'base') and (a.id<>control.data->>'asset'
            or t->>'id'<>control.data->>'coin' or t->>'issuer'<>control.data->>'issuer' or t->>'mint'<>control.data->>'base'))
    ), fingerprint as materialized (select id,data,encode(sha256(convert_to(data::text,'UTF8')),'hex') digest from proofs)
    select id,digest,data from fingerprint where (${known}::text::jsonb->>id) is distinct from digest
    union all select k,null::text,null::jsonb from jsonb_object_keys(${known}::text::jsonb) keys(k)
      where not exists(select 1 from fingerprint where id=k)`;
  const rows = new Map(prior?.rows);
  for (const { id, data, digest } of delta) {
    if (data) rows.set(id, { digest, data });
    else rows.delete(id);
  }
  const proofs = [...rows.keys()].sort().map((id) => rows.get(id)!.data);
  const bytes =
    !delta.length && prior
      ? prior.bytes
      : Buffer.byteLength(JSON.stringify([...rows]));
  cache.delete(asset);
  if (bytes <= proofCacheBytes) {
    cache.set(asset, { rows, bytes });
    let total = [...cache.values()].reduce(
      (sum, entry) => sum + entry.bytes,
      0,
    );
    while (cache.size > proofCacheEntries || total > proofCacheBytes) {
      const key = cache.keys().next().value!;
      total -= cache.get(key)!.bytes;
      cache.delete(key);
    }
  }
  return structuredClone(proofs);
}

type Mapping = {
  asset: string;
  t: Token;
  job: string;
  hasMarket?: boolean;
  missingQuote?: boolean;
  updated?: Date;
  hasProof?: boolean;
  state: {
    page?: number | null;
    complete?: boolean;
    seeded?: boolean;
    batchChecked?: number;
    discoveryDeferred?: boolean;
    seedOutcome?: string;
    retry?: boolean;
    next?: number;
    staged?: PoolProof[];
    published?: boolean;
    rejected?: number;
    signature?: string;
    signatures?: string[];
    reason?: string | null;
  } | null;
};
type Control = { id: string; data: unknown };
type DexResult = {
  operation: "category" | "tokens" | "pools" | "deep";
  requested: number;
  returned: number;
  completed: number;
  partial?: number;
  rejected?: number;
  discovered?: number;
  omitted?: number;
};
export const tokenResource = z.object({
  id: z.string(),
  type: z.literal("token"),
  attributes: z.object({
    address: z.string(),
    coingecko_coin_id: z.string().nullish(),
  }),
  relationships: z
    .object({
      top_pools: z
        .object({
          data: z.array(z.object({ id: z.string(), type: z.literal("pool") })),
        })
        .optional(),
    })
    .optional(),
});
const tokenList = z.object({
  data: z.array(z.unknown()),
  included: z.array(z.unknown()).optional(),
});
const tokenLimit = 50;
const categoryKey = "dex-category-v1";
const seedInterval = 7 * day;
const activityHints = new Set(hints);
type PoolHint = {
  asset: string;
  coin: string;
  issuer: string;
  mint: string;
  pool: string;
  quoteId?: string;
  dex?: string;
  next?: number;
};
const hintRecord = (hint: PoolHint) => ({
  id: "dex-hint:" + hint.pool + ":" + hint.mint,
  data: hint,
});
export async function savePoolHints(
  db: Sql,
  p: Provider,
  asset: string,
  t: Token,
  hints: { pool: string; quoteId?: string; dex?: string }[],
) {
  if (!hints.length) return;
  const records = uniqueItems(hints, (h) => h.pool, 50)
    .filter((h) => isAddress(h.pool))
    .map((h) =>
      hintRecord({
        asset,
        coin: t.id,
        issuer: t.issuer,
        mint: t.mint,
        ...h,
      }),
    );
  if (!records.length) return;
  await db.begin(async (tx) => {
    await p.verifyLease(tx);
    await tx`insert into rwabit.control(id,data)
      select id,data from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb)v(id text,data jsonb)
      on conflict(id) do nothing`;
  });
}

async function persist(
  db: Sql,
  p: Provider,
  proofs: PoolProof[],
  records: Control[],
  affected: string[] = [],
) {
  const unique = uniqueItems(
    proofs,
    (item) => item.pool,
    Math.max(1, proofs.length),
  );
  await db.begin(async (tx) => {
    await p.verifyLease(tx);
    if (unique.length)
      await tx`insert into rwabit.control(id,data) select concat('dex-pool:',d->>'pool'),d
        from jsonb_array_elements(${JSON.stringify(unique)}::text::jsonb)d
        on conflict(id) do update set data=excluded.data,at=now()
        where control.data->>'base'=excluded.data->>'base' and control.data->>'coin'=excluded.data->>'coin'
          and control.data->>'quote'=excluded.data->>'quote' and control.data->>'dex'=excluded.data->>'dex'
          and control.data->>'asset'=excluded.data->>'asset' and control.data->>'issuer'=excluded.data->>'issuer'
          and coalesce((control.data->>'stateObserved')::bigint,0)<=coalesce((excluded.data->>'stateObserved')::bigint,0)`;
    if (records.length)
      await tx`insert into rwabit.control(id,data) select id,data from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb) v(id text,data jsonb)
        on conflict(id) do update set data=excluded.data,at=now()`;
    if (affected.length)
      await tx`update rwabit.asset set due=least(due,now()) where id=any(${tx.array(affected)}::text[])
        and not(schedule?'claimedDue')`;
  });
}

const identity = (raw: unknown) => {
  const result = poolSchema.safeParse(raw);
  return result.success ? result.data : null;
};
function matchedPools(
  rows: unknown[],
  mappings: Mapping[],
  source: string,
  now: number,
  included?: z.infer<typeof includedResource>[],
) {
  const owners = new Map(mappings.map((m) => ["solana_" + m.t.mint, m]));
  return rows.flatMap((raw) => {
    const r = identity(raw);
    if (!r) return [];
    const m =
      owners.get(r.relationships.base_token.data.id) ??
      owners.get(r.relationships.quote_token.data.id);
    return m ? (poolProof(raw, m.asset, m.t, source, now, included) ?? []) : [];
  });
}

export const poolRetryMs = (misses: number) =>
  Math.min(7 * day, 15 * 60000 * 4 ** Math.min(5, misses));
export async function dexMaintenance(
  db: Sql,
  p: Provider,
  discovery = true,
): Promise<DexResult | false> {
  const now = Date.now();
  const [settings] = await db`select
    (select least(50,greatest(1,(data->>'limit')::int)) from rwabit.control where id='pool-batch-entitlement' and at>now()-interval '1 hour') batch,
    (select data from rwabit.control where id=${categoryKey} and ${discovery}::boolean) category,
    (select extract(epoch from at)*1000 from rwabit.control where id=${categoryKey}) "categoryAt",
    (select data from rwabit.control where id='dex-last-batch') previous,
    (select data-'scope' from rwabit.control where id='dex-batch-capability' and data->>'scope'=${capabilityScope()}) capability`;
  const planLimit = Number(settings.batch ?? 1);
  const limit = Math.max(
    planLimit,
    Math.min(50, Number(settings.capability?.pools ?? 1)),
  );
  const tokenCapacity = Math.max(
    planLimit,
    Math.min(50, Number(settings.capability?.tokens ?? 1)),
  );
  const jobs = !discovery
    ? []
    : await db<Mapping[]>`with mappings as (
    select a.id asset,t,a.tier,count(*) over(partition by upper(t->>'mint')) owners
    from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t
  ), jobs as (select *,concat('dex-job:',asset,':',t->>'id',':',t->>'issuer',':',t->>'mint') job from mappings)
  select j.asset,j.t,j.job,
    case when coalesce((c.data->>'page')::int,0)>1 then c.data-'staged' else c.data end state,c.at updated,
    exists(select 1 from rwabit.eligible_market m where m.asset=j.asset and m.data->>'coin'=j.t->>'id'
      and m.data->>'quoteId' in ('usd-coin','tether') and m.venue<>'ondo_global_markets') "hasMarket",
    exists(select 1 from rwabit.control proof where proof.id like 'dex-pool:%'
      and proof.data->>'asset'=j.asset and proof.data->>'base'=j.t->>'mint'
      and proof.data->>'coin'=j.t->>'id' and proof.data->>'issuer'=j.t->>'issuer'
      and (proof.data->>'verified')::bigint > ${now - 7 * day}) "hasProof"
    ,exists(select 1 from rwabit.eligible_market m where m.asset=j.asset and m.mint=j.t->>'mint'
        and m.data->>'coin'=j.t->>'id' and m.data->>'issuer'=j.t->>'issuer' and m.data->>'kind'='CEX'
        and not coalesce((m.data->>'flag')::boolean,false) and m.data->>'quoteId' in ('usd-coin','tether')
        and not exists(select 1 from rwabit.control c2 where c2.id like 'dex-pool:%' and c2.data->>'asset'=j.asset
          and c2.data->>'coin'=j.t->>'id' and c2.data->>'base'=j.t->>'mint' and c2.data->>'issuer'=j.t->>'issuer'
          and c2.data->>'quoteId'=m.data->>'quoteId' and (c2.data->>'verified')::bigint>${now - 7 * day})) "missingQuote"
    from jobs j left join rwabit.control c on c.id=j.job
    where owners=1 and coalesce((c.data->>'next')::bigint,0)<=${now}
    order by (coalesce((c.data->>'batchChecked')::bigint,0)=0 and not coalesce((c.data->>'complete')::boolean,false)
      and coalesce((c.data->>'page')::int,0)<=1) desc,
      (coalesce((c.data->>'page')::int,0)>1) desc,
      (t->>'id'=any(${db.array(hints)}::text[])) desc,j.tier,c.at nulls first,asset,t->>'id'
    limit 100`;
  const wantedSeeds = uniqueItems(
    jobs.filter(
      (j) =>
        !j.state?.page &&
        (!j.hasProof || j.missingQuote) &&
        (j.state?.batchChecked ??
          (j.state?.seeded ? Number(j.updated ?? 0) : 0)) <=
          now - seedInterval,
    ),
    (j) => j.t.mint,
    tokenCapacity,
  );
  const deep = jobs.find(
    (j) => (j.state?.page ?? 0) > 1 || (j.state?.page === 1 && j.state.retry),
  );
  const legacyDryPages =
    !settings.category?.accepted && !settings.category?.emptyPages
      ? Math.max(0, Number(settings.category?.page ?? 1) - 1)
      : 0;
  const categoryNext = Math.max(
    Number(settings.category?.next ?? 0),
    legacyDryPages >= 3 ? Number(settings.categoryAt ?? 0) + seedInterval : 0,
  );
  // Alternate discovery and due pool-state batches within the dedicated DEX lane.
  if (!jobs.length || settings.previous?.operation !== "pools") {
    const pending = await db<
      { id: string; data: PoolHint; t: Token }[]
    >`select h.id,h.data,t from rwabit.control h
      join rwabit.eligible_asset a on a.id=h.data->>'asset'
      cross join lateral jsonb_array_elements(a.tokens) t
      where h.id like 'dex-hint:%' and h.at>now()-interval '7 days'
        and coalesce((h.data->>'next')::bigint,0)<=${now}
        and t->>'id'=h.data->>'coin' and t->>'issuer'=h.data->>'issuer' and t->>'mint'=h.data->>'mint'
        and not exists(select 1 from rwabit.eligible_asset a2 cross join lateral jsonb_array_elements(a2.tokens) t2
          where upper(t2->>'mint')=upper(t->>'mint') and
          (a2.id<>a.id or t2->>'mint'<>t->>'mint' or t2->>'id'<>t->>'id' or t2->>'issuer'<>t->>'issuer'))
        and not exists(select 1 from rwabit.control c where c.id=concat('dex-pool:',h.data->>'pool')
          and ((c.data->>'verified')::bigint>${now - 7 * day} or (c.data->>'retryAfter')::bigint>${now}))
      order by a.tier,h.at desc,h.id limit ${limit}`;
    const due = await db<{ data: PoolProof; interval: number }[]>`select c.data,
      cadence.seconds as interval
      from rwabit.control c join rwabit.eligible_asset a on a.id=c.data->>'asset'
      cross join lateral (select greatest(60,least(86400,coalesce((a.schedule->>'interval')::int,21600))) seconds) cadence
      where a.tokens @> jsonb_build_array(jsonb_build_object('id',c.data->>'coin','issuer',c.data->>'issuer','mint',c.data->>'base'))
        and c.id like 'dex-pool:%' and ((c.data->>'verified')::bigint>0 or c.data->>'reason'='missing or conflicting pool')
        and coalesce((c.data->>'retryAfter')::bigint,0)<=${now}
        and (coalesce((c.data->>'stateDue')::bigint,extract(epoch from c.at)*1000+cadence.seconds*1000)<=${now}::bigint+5000)
      order by a.tier,coalesce((c.data->>'stateDue')::bigint,0),c.at limit ${limit}`;
    const addressBatch = uniqueItems(
      [...pending, ...due],
      (r) => r.data.pool,
      limit,
    ).map((r) => r.data.pool);
    const requested = new Set(addressBatch);
    if (addressBatch.length) {
      const path =
        "/onchain/networks/solana/pools/multi/" +
        addressBatch.join(",") +
        "?" +
        include;
      const body = poolList.parse(await p.get(path));
      const byPool = new Map<string, unknown>();
      const conflicting = new Set<string>();
      for (const raw of body.data) {
        const id = identity(raw)?.attributes.address;
        if (!id) continue;
        if (byPool.has(id)) conflicting.add(id);
        byPool.set(id, raw);
      }
      const valid: PoolProof[] = [],
        invalid: Control[] = [];
      for (const { data: prior, interval } of due) {
        if (!requested.has(prior.pool)) continue;
        const token = {
          id: prior.coin,
          mint: prior.base,
          issuer: prior.issuer,
        } as Token;
        const next = conflicting.has(prior.pool)
          ? null
          : poolProof(
              byPool.get(prior.pool),
              prior.asset,
              token,
              "pools/multi",
              now,
              body.included,
            );
        if (next?.quote === prior.quote && next.dex === prior.dex) {
          valid.push({
            ...next,
            verified: prior.verified > now - day ? prior.verified : now,
            stateDue:
              now +
              Math.max(interval * 1000, next.trades15m === 0 ? 6 * 3600000 : 0),
          });
        } else {
          invalid.push({
            id: "dex-pool:" + prior.pool,
            data: {
              ...prior,
              verified: 0,
              misses: (prior.misses ?? 0) + 1,
              retryAfter: now + poolRetryMs(prior.misses ?? 0),
              reason: "missing or conflicting pool",
            },
          });
        }
      }
      const discovered: PoolProof[] = [];
      const hintStates: Control[] = [];
      for (const hint of pending) {
        if (!requested.has(hint.data.pool)) continue;
        const h = hint.data;
        const proof = conflicting.has(h.pool)
          ? null
          : poolProof(
              byPool.get(h.pool),
              h.asset,
              hint.t,
              "pools/multi from hint",
              now,
              body.included,
            );
        if (
          proof &&
          (!h.quoteId || proof.quoteId === h.quoteId) &&
          (!h.dex || proof.dex === h.dex)
        )
          discovered.push(proof);
        else hintStates.push({ id: hint.id, data: { ...h, next: now + day } });
      }
      const result = {
        operation: "pools",
        requested: addressBatch.length,
        returned: new Set([...valid, ...discovered].map((p) => p.pool)).size,
        completed: 0,
        discovered: discovered.length,
        partial: invalid.length + hintStates.length,
      } as const;
      await persist(
        db,
        p,
        [...valid, ...discovered],
        [...invalid, ...hintStates, { id: "dex-last-batch", data: result }],
        [...new Set(discovered.map((p) => p.asset))],
      );
      return result;
    }
  }
  if (!discovery) return false;
  if (
    (planLimit > 1 || settings.capability?.category === true) &&
    jobs.length &&
    wantedSeeds.length < 2 &&
    !deep &&
    categoryNext <= now
  ) {
    const page = settings.category?.page ?? 1;
    try {
      const raw = poolList.parse(
        await p.get(
          "/onchain/categories/tokenized-stocks/pools?" +
            include +
            "&page=" +
            page,
        ),
      );
      if (raw.data.length > 20) throw Error("Unexpected pool page size");
      const bases = raw.data.flatMap((r) => {
        const ids = identity(r)?.relationships;
        return ids
          ? [ids.base_token.data.id, ids.quote_token.data.id]
              .filter((v) => v.startsWith("solana_"))
              .map((v) => v.slice(7))
          : [];
      });
      const owners = await db<Mapping[]>`with m as (
        select a.id asset,t,count(*) over(partition by upper(t->>'mint')) owners
        from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t
        where upper(t->>'mint')=any(${db.array(bases.map((v) => v.toUpperCase()))}::text[]))
        select asset,t from m where owners=1 and t->>'mint'=any(${db.array(bases)}::text[])`;
      const verified = matchedPools(
        raw.data,
        owners,
        "pool-category",
        now,
        raw.included,
      );
      const sig = createHash("sha256")
        .update(raw.data.map((r) => identity(r)?.id ?? "").join("|"))
        .digest("hex");
      const more =
        raw.data.length === 20 &&
        !(settings.category?.signatures ?? []).includes(sig);
      const known = verified.length
        ? await db`select id from rwabit.control where id=any(${db.array(verified.map((p) => "dex-pool:" + p.pool))}::text[])`
        : [];
      const prior = new Set(known.map((r) => r.id));
      const discovered = verified.filter(
        (p) => !prior.has("dex-pool:" + p.pool),
      );
      const emptyPages = discovered.length
        ? 0
        : Number(settings.category?.emptyPages ?? legacyDryPages) + 1;
      const result = {
        operation: "category",
        requested: raw.data.length,
        returned: verified.length,
        discovered: discovered.length,
        completed: 0,
      } as const;
      await persist(
        db,
        p,
        verified,
        [
          {
            id: categoryKey,
            data: {
              page: more ? page + 1 : 1,
              signatures: more
                ? [...(settings.category?.signatures ?? []), sig].slice(-30)
                : [],
              next: now + (emptyPages >= 3 ? seedInterval : more ? 60000 : day),
              emptyPages,
              reason:
                emptyPages >= 3
                  ? "category produced no new verified pools"
                  : null,
              accepted: (settings.category?.accepted ?? 0) + verified.length,
            },
          },
          { id: "dex-last-batch", data: result },
        ],
        [...new Set(discovered.map((p) => p.asset))],
      );
      return result;
    } catch (error) {
      if (p.blocked) throw error;
      await persist(
        db,
        p,
        [],
        [
          {
            id: categoryKey,
            data: {
              ...settings.category,
              page,
              next: now + day,
              reason: safeReason(error),
            },
          },
        ],
      );
      const reason = safeReason(error);
      if (
        ![
          "Provider HTTP 400",
          "Provider HTTP 404",
          "Provider HTTP 422",
        ].includes(reason)
      )
        throw error;
      return {
        operation: "category",
        requested: 0,
        returned: 0,
        completed: 0,
        partial: 1,
      };
    }
  }
  const unseeded = wantedSeeds;
  if (
    tokenCapacity > 1 &&
    unseeded.length >= 2 &&
    (!deep || settings.previous?.operation !== "tokens")
  ) {
    const path =
      "/onchain/networks/solana/tokens/multi/" +
      unseeded.map((j) => j.t.mint).join(",") +
      "?include=top_pools";
    const raw = tokenList.parse(await p.get(path));
    const proofs: PoolProof[] = [],
      records: Control[] = [];
    let returned = 0;
    const included = new Map<string, unknown>();
    const duplicates = new Set<string>();
    for (const entry of raw.included ?? []) {
      if (
        typeof entry !== "object" ||
        entry === null ||
        !("id" in entry) ||
        typeof entry.id !== "string"
      )
        continue;
      if (included.has(entry.id)) duplicates.add(entry.id);
      included.set(entry.id, entry);
    }
    for (const j of unseeded) {
      const matches = raw.data.flatMap((v) => {
        const r = tokenResource.safeParse(v);
        return r.success &&
          r.data.id === "solana_" + j.t.mint &&
          r.data.attributes.address === j.t.mint
          ? [r.data]
          : [];
      });
      const valid =
        matches.length === 1 &&
        (matches[0].attributes.coingecko_coin_id == null ||
          matches[0].attributes.coingecko_coin_id === j.t.id);
      const before = proofs.length;
      if (valid) {
        returned++;
        for (const relation of matches[0].relationships?.top_pools?.data ??
          []) {
          const id = relation.id;
          if (
            !id.startsWith("solana_") ||
            !isAddress(id.slice(7)) ||
            duplicates.has(id)
          )
            continue;
          const item = included.get(id);
          const pool = identity(item);
          const proof = poolProof(
            item,
            j.asset,
            j.t,
            "tokens/multi top pools",
            now,
          );
          if (proof) proofs.push(proof);
          // A complete pool record can disprove quote/identity. Only missing
          // relationships need a second batched lookup.
          else if (!pool)
            records.push(
              hintRecord({
                asset: j.asset,
                coin: j.t.id,
                issuer: j.t.issuer,
                mint: j.t.mint,
                pool: id.slice(7),
              }),
            );
        }
      }
      const covered = j.hasProof || proofs.length > before;
      const targeted = Boolean(
        j.missingQuote ||
        ((j.hasMarket || activityHints.has(j.t.id)) && !covered),
      );
      records.push({
        id: j.job,
        data: {
          ...j.state,
          asset: j.asset,
          coin: j.t.id,
          issuer: j.t.issuer,
          mint: j.t.mint,
          batchChecked: now,
          seeded: true,
          complete: Boolean(j.state?.complete),
          discoveryDeferred: !targeted,
          next: now + (targeted ? (valid ? 120000 : 0) : seedInterval),
          seedOutcome: !valid
            ? "missing or conflicting token"
            : covered
              ? "verified pool"
              : "no supported top pool",
          reason: targeted
            ? "market evidence warrants targeted discovery"
            : "ranked coverage retained; deep discovery deferred",
        },
      });
    }
    const result = {
      operation: "tokens",
      requested: unseeded.length,
      returned,
      completed: 0,
      partial: unseeded.length - returned,
      discovered: proofs.length,
    } as const;
    records.push({ id: "dex-last-batch", data: result });
    await persist(db, p, proofs, records, [
      ...new Set(proofs.map((p) => p.asset)),
    ]);
    return result;
  }
  const needsDeep = (j: Mapping) =>
    j.missingQuote ||
    (!j.hasProof && (j.hasMarket || activityHints.has(j.t.id)));
  const job = deep ?? jobs.find(needsDeep);
  const deferred = jobs
    .filter((j) => !needsDeep(j))
    .filter((j) => !j.state?.page && j.job !== job?.job)
    .map((j) => ({
      id: j.job,
      data: {
        ...j.state,
        asset: j.asset,
        coin: j.t.id,
        mint: j.t.mint,
        issuer: j.t.issuer,
        discoveryDeferred: true,
        next: now + seedInterval,
        reason: "no unresolved market evidence for individual discovery",
      },
    }));
  if (deferred.length) await persist(db, p, [], deferred);
  if (!job) {
    // Only signal first pass completion if every eligible unique mapping completed.
    const done = await db`insert into rwabit.control(id,data)
      select 'dex-backfill-completed','true'::jsonb where exists(select 1 from rwabit.control where id like 'dex-job:%')
      and not exists(select 1 from (select a.id,t,count(*) over(partition by upper(t->>'mint')) owners
        from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t) m
      left join rwabit.control c on c.id=concat('dex-job:',m.id,':',t->>'id',':',t->>'issuer',':',t->>'mint')
      where owners=1 and coalesce((c.data->>'complete')::boolean,false)=false)
      on conflict do nothing returning id`;
    if (done.length)
      console.info(
        "Initial DEX backfill completed for unambiguous eligible mappings",
      );
    return false;
  }
  const token = job.t,
    page = job.state?.page || 1;
  if (page > 1) {
    // Pagination proofs can dwarf the scheduler state. Only the selected deep
    // job needs them; pool refreshes and the other 99 candidates do not. Restore
    // them before any selected-job write, including an entitlement pause.
    const [saved] = await db<{ staged: PoolProof[] | null }[]>`
      select data->'staged' staged from rwabit.control where id=${job.job}`;
    if (job.state) job.state.staged = saved?.staged ?? [];
  }
  if (page > 10 && limit === 1) {
    await persist(
      db,
      p,
      [],
      [
        {
          id: job.job,
          data: {
            ...job.state,
            next: now + 3600000,
            retry: true,
            reason: "Analyst entitlement required for saved page",
          },
        },
      ],
    );
    return false;
  }
  const path =
    "/onchain/networks/solana/tokens/" +
    token.mint +
    "/pools?" +
    include +
    "&page=" +
    page;
  try {
    const body = poolList.parse(await p.get(path));
    if (body.data.length > 20) throw Error("Unexpected pool page size");
    const sig = createHash("sha256")
      .update(body.data.map((r) => identity(r)?.id ?? "").join("|"))
      .digest("hex");
    if ((job.state?.signatures ?? []).includes(sig))
      throw Error("Repeated pool page");
    if (body.data.some((r) => !identity(r))) throw Error("Malformed pool page");
    const pools = matchedPools(body.data, [job], path, now, body.included);
    const all = new Map(
      (page === 1 ? [] : (job.state?.staged ?? [])).map((p) => [p.pool, p]),
    );
    for (const proof of pools) all.set(proof.pool, proof);
    const more = body.data.length === 20;
    const state = {
      asset: job.asset,
      coin: token.id,
      mint: token.mint,
      issuer: token.issuer,
      found: all.size,
      discoveryDeferred: false,
      batchChecked: job.state?.batchChecked,
      page: more ? page + 1 : null,
      complete: !more,
      seeded: true,
      staged: more ? [...all.values()] : [],
      published: true,
      signatures: more ? [...(job.state?.signatures ?? []), sig] : [],
      next: more ? now : now + seedInterval,
      rejected:
        (page === 1 ? 0 : (job.state?.rejected ?? 0)) +
        body.data.length -
        pools.length,
      reason: more
        ? "pagination pending"
        : all.size
          ? null
          : "no verified stablecoin pool",
    };
    const result = {
      operation: "deep",
      requested: body.data.length,
      returned: pools.length,
      completed: more ? 0 : 1,
      rejected: body.data.length - pools.length,
    } as const;
    await persist(
      db,
      p,
      job.state?.published ? pools : [...all.values()],
      [
        { id: job.job, data: state },
        { id: "dex-last-batch", data: result },
      ],
      pools.length ? [job.asset] : [],
    );
    return result;
  } catch (error) {
    if (p.blocked) throw error;
    const reason = safeReason(error);
    const boundary =
      reason === "Repeated pool page" ||
      ["Provider HTTP 400", "Provider HTTP 404", "Provider HTTP 422"].includes(
        reason,
      );
    await persist(
      db,
      p,
      [],
      [
        {
          id: job.job,
          data: {
            ...job.state,
            asset: job.asset,
            coin: token.id,
            mint: token.mint,
            issuer: token.issuer,
            page,
            next: now + (boundary ? day : 300000),
            complete: false,
            retry: true,
            reason: boundary
              ? "provider pagination boundary; cursor saved"
              : "pool discovery deferred",
          },
        },
      ],
    );
    if (!boundary) throw error;
    return {
      operation: "deep",
      requested: 0,
      returned: 0,
      completed: 0,
      partial: 1,
    };
  }
}
