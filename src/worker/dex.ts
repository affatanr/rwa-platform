import { isAddress } from "@solana/addresses";
import { z } from "zod";
import type { Sql } from "postgres";
import type { Token } from "../lib/model";
import { stableMints, venueFamily } from "./quotes";
import hints from "./dex-priority.json";
import type { Provider } from "./budget";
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
    reserve_in_usd: z.string().nullish(),
    volume_usd: z.object({ h24: z.string().nullish() }).nullish(),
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
  const q = Object.entries(stableMints).find(
    ([, v]) => r.quote_token.data.id === "solana_" + v.mint,
  );
  if (
    !q ||
    !isAddress(t.mint) ||
    !isAddress(a.address) ||
    id !== "solana_" + a.address ||
    r.base_token.data.id !== "solana_" + t.mint ||
    r.base_token.data.type !== "token" ||
    r.quote_token.data.type !== "token" ||
    r.dex.data.type !== "dex" ||
    !r.dex.data.id
  )
    return null;
  for (const entry of included) {
    if (entry.id !== r.base_token.data.id && entry.id !== r.quote_token.data.id)
      continue;
    const base = entry.id === r.base_token.data.id,
      meta = entry.attributes;
    if (
      entry.type !== "token" ||
      (meta?.address != null && meta.address !== (base ? t.mint : q[1].mint)) ||
      (meta?.coingecko_coin_id != null &&
        meta.coingecko_coin_id !== (base ? t.id : q[0]))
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
    native: a.base_token_price_quote_token ?? null,
    usd: a.base_token_price_usd ?? null,
    liquidity: a.reserve_in_usd ?? null,
    volume: a.volume_usd?.h24 ?? null,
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
) {
  if (!Object.hasOwn(stableMints, quoteId)) return null;
  const match = (raw: string, mint: string) =>
    raw === mint || raw === mint.toUpperCase();
  const eligible = proofs.filter(
    (p) =>
      p.asset === asset &&
      p.coin === t.id &&
      p.issuer === t.issuer &&
      p.base === t.mint &&
      p.quoteId === quoteId &&
      p.quote === stableMints[quoteId].mint &&
      p.dex === venue &&
      p.verified <= now &&
      now - p.verified < 7 * day &&
      match(base, p.base) &&
      match(target, p.quote),
  );
  return eligible.length === 1 ? eligible[0] : null;
}
const poolList = z.object({
  data: z.array(z.unknown()),
  included: z.array(includedResource).optional(),
});
const include = "include=base_token,quote_token,dex";
export async function assetProofs(db: Sql, asset: string) {
  const rows =
    await db`select data from rwabit.control where id like 'dex-pool:%' and data->>'asset'=${asset} and (data->>'verified')::bigint>${Date.now() - 7 * day}
    and not exists(select 1 from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t where upper(t->>'mint')=upper(control.data->>'base') and (a.id<>control.data->>'asset' or t->>'id'<>control.data->>'coin' or t->>'issuer'<>control.data->>'issuer' or t->>'mint'<>control.data->>'base'))`;
  return rows.map((r) => r.data as PoolProof);
}
export async function dexMaintenance(db: Sql, p: Provider) {
  // Only unique verified mappings can own an on-chain address. The persistent
  // job key includes the issuer and stock so remapping cannot reuse a verdict.
  const [job] = await db`with mappings as (
 select a.id asset,t,count(*) over(partition by upper(t->>'mint')) owners from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens)t
 ), jobs as(select *,concat('dex-job:',asset,':',t->>'id',':',t->>'issuer',':',t->>'mint') job from mappings)
 select j.*,c.data state from jobs j left join rwabit.control c on c.id=j.job where owners=1 and coalesce((c.data->>'next')::bigint,0)<=${Date.now()}
 order by (t->>'id'=any(${db.array(hints)}::text[])) desc,c.at nulls first,asset,t->>'id' limit 1`;
  const [lastBatch] =
    await db`select at from rwabit.control where id='dex-last-batch'`;
  if (!lastBatch || Date.now() - new Date(lastBatch.at).getTime() > 60000) {
    const due =
      await db`select data from rwabit.control where id like 'dex-pool:%' and (data->>'verified')::bigint>0 and at<now()-interval '1 day' and coalesce((data->>'retryAfter')::bigint,0)<=${Date.now()} order by at limit coalesce((select least(50,greatest(1,(data->>'limit')::int)) from rwabit.control where id='pool-batch-entitlement' and at>now()-interval '1 hour'),1)`;
    if (due.length) {
      const ids = due.map((r) => r.data.pool);
      const path =
        "/onchain/networks/solana/pools/multi/" + ids.join(",") + "?" + include;
      const body = poolList.parse(await p.get(path));
      await db.begin(async (tx) => {
        await p.verifyLease(tx);
        for (const r of due) {
          const prior = r.data as PoolProof;
          const t = {
            id: prior.coin,
            mint: prior.base,
            issuer: prior.issuer,
          } as Token;
          const verified = body.data
            .map((raw) =>
              poolProof(
                raw,
                prior.asset,
                t,
                "pools/multi",
                Date.now(),
                body.included,
              ),
            )
            .find(
              (v) =>
                v?.pool === prior.pool &&
                v.quote === prior.quote &&
                v.dex === prior.dex,
            );
          if (verified)
            await tx`update rwabit.control set data=${JSON.stringify(verified)}::text::jsonb,at=now() where id=${"dex-pool:" + prior.pool}`;
          else
            await tx`update rwabit.control set data=data||jsonb_build_object('verified',0,'retryAfter',${Date.now() + day}::bigint,'reason','missing or conflicting pool') where id=${"dex-pool:" + prior.pool}`;
        }
        await tx`insert into rwabit.control(id,data) values('dex-last-batch',${JSON.stringify({ requested: ids.length, returned: body.data.length })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
      });
      return true;
    }
  }
  if (!job) {
    const done =
      await db`insert into rwabit.control(id,data) select 'dex-backfill-completed','true'::jsonb where exists(select 1 from rwabit.control where id like 'dex-job:%') and not exists(select 1 from rwabit.control where id like 'dex-job:%' and data->>'complete'<>'true') on conflict do nothing returning id`;
    if (done.length)
      console.info(
        "Initial DEX backfill completed for unambiguous eligible mappings",
      );
    return false;
  }
  const token = job.t as Token,
    page = Number(job.state?.page || 1),
    path =
      "/onchain/networks/solana/tokens/" +
      token.mint +
      "/pools?" +
      include +
      "&page=" +
      page;
  const now = Date.now();
  try {
    const body = poolList.parse(await p.get(path));
    const pools = body.data.flatMap(
      (raw) => poolProof(raw, job.asset, token, path, now, body.included) ?? [],
    );
    if (body.data.length > 20) throw Error("Unexpected pool page size");
    const nextPage = body.data.length === 20 && page < 10 ? page + 1 : null;
    const truncated = body.data.length === 20 && page === 10;
    const rejected =
      (page === 1 ? 0 : Number(job.state?.rejected || 0)) +
      body.data.length -
      pools.length;
    const all = new Map<string, PoolProof>();
    for (const proof of [
      ...(page === 1 ? [] : (job.state?.staged ?? [])),
      ...pools,
    ])
      all.set(proof.pool, proof);
    const complete = !nextPage && !truncated;
    const ids = [...all.keys()];
    const state = {
      asset: job.asset,
      coin: token.id,
      mint: token.mint,
      issuer: token.issuer,
      found: all.size,
      page: nextPage,
      complete,
      staged: nextPage ? [...all.values()] : [],
      next: nextPage ? now : now + (all.size && complete ? 7 : 2) * day,
      rejected,
      reason: truncated
        ? "pagination limit"
        : nextPage
          ? "pagination pending"
          : all.size
            ? null
            : "no verified stablecoin pool",
    };
    await db.begin(async (tx) => {
      await p.verifyLease(tx);
      if (complete) {
        for (const pool of all.values())
          await tx`insert into rwabit.control(id,data) values(${"dex-pool:" + pool.pool},${JSON.stringify(pool)}::text::jsonb)
         on conflict(id) do update set at=now(),data=excluded.data where control.data->>'base'=excluded.data->>'base' and control.data->>'coin'=excluded.data->>'coin' and control.data->>'asset'=excluded.data->>'asset' and control.data->>'issuer'=excluded.data->>'issuer'`;
        await tx`update rwabit.control set data=data||'{"verified":0,"reason":"absent from complete discovery"}'::jsonb where id like 'dex-pool:%' and data->>'asset'=${job.asset} and data->>'coin'=${token.id} and data->>'base'=${token.mint} and not(data->>'pool'=any(${tx.array(ids)}::text[]))`;
        if (all.size)
          await tx`update rwabit.asset set due=least(due,now()),schedule=schedule-'batchCoverage' where id=${job.asset}`;
      }
      await tx`insert into rwabit.control(id,data) values(${job.job},${JSON.stringify(state)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    });
    return true;
  } catch (error) {
    await db`insert into rwabit.control(id,data) values(${job.job},${JSON.stringify({ ...job.state, asset: job.asset, page, next: now + 300000, complete: false, reason: "pool discovery deferred" })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    throw error;
  }
}
