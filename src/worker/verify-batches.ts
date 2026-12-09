import type { Sql } from "postgres";
import { z } from "zod";
import { batchKey } from "./cex-batch";
import { legsOf, stagingTicker } from "./normalize";
import { poolList, poolProof, tokenResource } from "./dex";
import { usable } from "../lib/domain";
import type { Leg, Token } from "../lib/model";
import { capabilityScope, type Provider } from "./budget";
import { safeReason } from "./errors";

export const verificationLimit = 14;

// Compare one venue against the same rows in the RWA baseline. This probe
// holds the worker lease but never publishes observations or moves deadlines.
type VerificationReport = {
  attempts: number;
  elapsedMs: number;
  stopped?: string;
  cex?: { equivalentCoverage: boolean } & Record<string, unknown>;
  dex?: { equivalentCoverage: boolean } & Record<string, unknown>;
};
export async function verifyBatches(
  db: Sql,
  p: Provider,
  stopping = () => false,
): Promise<VerificationReport> {
  const results: Pick<VerificationReport, "cex" | "dex"> = {};
  const start = performance.now();
  function request(path: string) {
    if (stopping()) throw Error("Bounded verification interrupted");
    return p.get(path);
  }
  try {
    const [venue] = await db`select venue,count(distinct asset) n
      from rwabit.eligible_market where data->>'kind'='CEX' and data->>'quoteId' in ('usd-coin','tether')
      and venue<>'ondo_global_markets' group by venue having count(distinct asset)>=4 order by n desc,venue limit 1`;
    if (!venue) throw Error("No representative exchange coverage");
    const assets = await db<
      { id: string; tokens: Token[] }[]
    >`select a.id,a.tokens from rwabit.eligible_asset a
      where exists(select 1 from rwabit.eligible_market m where m.asset=a.id and m.venue=${venue.venue}
        and m.data->>'kind'='CEX' and m.data->>'quoteId' in ('usd-coin','tether'))
      order by tier,due,a.id limit 4`;
    const coins = [
      ...new Set(assets.flatMap((a) => a.tokens.map((t) => t.id))),
    ];
    if (coins.length > 40) throw Error("Representative batch exceeds limit");
    const [quota] =
      await db`select checked from rwabit.quota where period_end>now() order by period desc limit 1`;
    if (
      !quota?.checked ||
      Date.now() - new Date(quota.checked).getTime() > 1800000
    )
      await request("/key");
    const responseSchema = z.object({
      tickers: z.array(z.unknown()).max(100),
      links: z.object({ next: z.string().nullable() }).optional(),
    });
    const normalize = (asset: (typeof assets)[number], raw: unknown[]) =>
      legsOf(
        raw,
        asset.id,
        asset.tokens,
        { [venue.venue]: { kind: "CEX" } },
        new Date().toISOString(),
        60,
      );
    const key = (l: Leg) => batchKey(l.coin, l.venue, l.quoteId!);
    async function pages(path: string) {
      const rows: unknown[] = [];
      let complete = false;
      for (let i = 1; i <= 2; i++) {
        const answer = responseSchema.parse(await request(path + "&page=" + i));
        if (answer.tickers.some((raw) => !stagingTicker(raw)))
          throw Error("Malformed ticker page");
        rows.push(...answer.tickers);
        if (
          answer.links
            ? answer.links.next === null
            : answer.tickers.length < 100
        ) {
          complete = true;
          break;
        }
      }
      return { rows, complete };
    }
    const baseline = new Map<string, Leg>(),
      matched = new Map<string, Leg>();
    const before = p.attempts;
    let baselineComplete = true;
    for (const asset of assets) {
      const feed = await pages(
        "/rwas/" +
          encodeURIComponent(asset.id) +
          "/tickers?order=volume_desc&dex_pair_format=contract_address&depth=true",
      );
      for (const leg of normalize(asset, feed.rows))
        baseline.set(key(leg), leg);
      baselineComplete &&= feed.complete;
    }
    const baselineAttempts = p.attempts - before;
    const batch = await pages(
      "/exchanges/" +
        encodeURIComponent(venue.venue) +
        "/tickers?coin_ids=" +
        encodeURIComponent(coins.join(",")) +
        "&depth=true&order=base_target",
    );
    for (const asset of assets)
      for (const leg of normalize(asset, batch.rows))
        matched.set(key(leg), leg);
    const comparedAt = Date.now();
    const freshness = { baseline: 0, batch: 0, lost: 0 };
    let missing = 0,
      missingFields = 0;
    for (const [market, individual] of baseline) {
      const bundled = matched.get(market);
      const fresh = usable(individual, comparedAt);
      if (fresh) freshness.baseline++;
      if (!bundled) {
        missing++;
        continue;
      }
      const batchFresh = usable(bundled, comparedAt);
      if (batchFresh) freshness.batch++;
      if (fresh && !batchFresh) freshness.lost++;
      if (
        (["up", "down", "volume"] as const).some(
          (field) => individual[field] !== null && bundled[field] === null,
        )
      )
        missingFields++;
    }
    results.cex = {
      venue: venue.venue,
      assets: assets.map((a) => a.id),
      coins: coins.length,
      baselineAttempts,
      batchAttempts: p.attempts - before - baselineAttempts,
      baselineMarkets: baseline.size,
      batchMarkets: matched.size,
      missing,
      missingFields,
      freshness,
      equivalentCoverage:
        baseline.size > 0 &&
        !missing &&
        !missingFields &&
        !freshness.lost &&
        baselineComplete &&
        batch.complete,
    };
    const poolRows =
      await db`select c.data from rwabit.control c join rwabit.eligible_asset a on a.id=c.data->>'asset'
      where c.id like 'dex-pool:%' and (c.data->>'verified')::bigint>${Date.now() - 7 * 86400000}
      order by a.tier,c.at desc,c.id limit 50`;
    const samples = poolRows.map((p) => p.data);
    const mintRows = await db<{ mint: string; coin: string }[]>`
       select c.data->>'base' mint, min(c.data->>'coin') coin from rwabit.control c
       join rwabit.eligible_asset a on a.id=c.data->>'asset'
       where c.id like 'dex-pool:%' and (c.data->>'verified')::bigint>${Date.now() - 7 * 86400000}
       and a.tokens @> jsonb_build_array(jsonb_build_object('id',c.data->>'coin','mint',c.data->>'base','issuer',c.data->>'issuer'))
       group by 1 having count(distinct c.data->>'coin')=1 order by max(c.at) desc,1 limit 50`;
    if (samples.length < 2 || mintRows.length < 2)
      throw Error(
        "Insufficient verified Solana pools for bounded verification",
      );
    const category = z
      .object({ data: z.array(z.unknown()).max(20) })
      .parse(
        await request(
          "/onchain/categories/tokenized-stocks/pools?include=base_token,quote_token,dex&page=1",
        ),
      );
    const mintIds = mintRows.map((row) => row.mint);
    const ids = z.object({ data: z.array(tokenResource).max(50) });
    const token = ids.parse(
      await request(
        "/onchain/networks/solana/tokens/multi/" +
          mintIds.join(",") +
          "?include=top_pools",
      ),
    );
    const pool = poolList.parse(
      await request(
        "/onchain/networks/solana/pools/multi/" +
          samples.map((row) => row.pool).join(",") +
          "?include=base_token,quote_token,dex",
      ),
    );
    const mintsReturned = mintRows.filter(({ mint, coin }) => {
      const rows = token.data.filter((v) => v.id === "solana_" + mint);
      return (
        rows.length === 1 &&
        rows[0].attributes.address === mint &&
        (rows[0].attributes.coingecko_coin_id == null ||
          rows[0].attributes.coingecko_coin_id === coin)
      );
    }).length;
    const poolsVerified = samples.filter(
      (row) =>
        pool.data.filter((raw) => {
          const proof = poolProof(
            raw,
            row.asset,
            { id: row.coin, mint: row.base, issuer: row.issuer } as Token,
            "verification",
            Date.now(),
            pool.included,
          );
          return (
            proof !== null &&
            proof.pool === row.pool &&
            proof.quote === row.quote &&
            proof.dex === row.dex
          );
        }).length === 1,
    ).length;
    results.dex = {
      categoryPagePools: category.data.length,
      mintsRequested: mintIds.length,
      mintsReturned,
      poolsRequested: samples.length,
      poolsVerified,
      equivalentCoverage:
        mintsReturned === mintIds.length && poolsVerified === samples.length,
    };
    // Some account responses report a generic plan name. Only a real bounded
    // probe can expand that account's conservative default.
    await db.begin(async (tx) => {
      await p.verifyLease(tx);
      await tx`insert into rwabit.control(id,data) values('dex-batch-capability',${JSON.stringify(
        {
          scope: capabilityScope(),
          tokens: Math.max(1, mintsReturned),
          pools: Math.max(1, poolsVerified),
          category: true,
        },
      )}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    });
    return {
      ...results,
      attempts: p.attempts,
      elapsedMs: Math.round(performance.now() - start),
    };
  } catch (error) {
    return {
      ...results,
      attempts: p.attempts,
      elapsedMs: Math.round(performance.now() - start),
      stopped: safeReason(error),
    };
  }
}
