import type { Sql } from "postgres";
import { z } from "zod";
import { isAddress } from "@solana/addresses";
import { currentDexLeg } from "../db/route-policy";
import { pairs, usable } from "../lib/domain";
import type { Asset, Leg, Token } from "../lib/model";
import { poolList, poolProof, tokenResource, type PoolProof } from "./dex";
import { type Provider } from "./budget";
import { safeReason } from "./errors";
import { tradeCache, tradesOf } from "./dex-trades";
import { stableMints } from "./quotes";

export const dexVerificationLimit = 12;

type ProbeToken = {
  asset: string;
  symbol: string;
  token: Token;
};
type Candidate = ProbeToken & {
  proof: PoolProof;
  market: Leg;
};

const multiTokens = z.object({
  data: z.array(z.unknown()).max(50),
  included: z.array(z.unknown()).optional(),
});
const tradeRows = z.object({ data: z.array(z.unknown()) });
const poolIdentity = z.object({
  attributes: z.object({ address: z.string() }),
  relationships: z.object({
    base_token: z.object({ data: z.object({ id: z.string() }) }),
    quote_token: z.object({ data: z.object({ id: z.string() }) }),
  }),
});
const includedResources = z.array(
  z.object({
    id: z.string(),
    type: z.string(),
    attributes: z
      .object({
        address: z.string().nullish(),
        coingecko_coin_id: z.string().nullish(),
      })
      .optional(),
  }),
);

/**
 * Read-only DEX market probe. The only writes caused by this function are the
 * quota reservations/reconciliation performed inside Provider.get.
 */
export async function verifyDexOptimization(
  db: Sql,
  p: Provider,
  stopping = () => false,
) {
  const start = performance.now();
  const startingAttempts = p.attempts;
  const report: Record<string, unknown> = {};
  const request = (path: string) => {
    if (stopping()) throw Error("Bounded verification interrupted");
    return p.get(path);
  };
  const finish = (stopped?: string) => ({
    ...report,
    attempts: p.attempts - startingAttempts,
    elapsedMs: Math.round(performance.now() - start),
    ...(stopped ? { stopped } : {}),
  });

  try {
    // Select only exact, recently proven Solana stock pools that already feed
    // a comparable DEX market. Duplicate/ambiguous mint owners are excluded.
    const localRows = await db<Candidate[]>`
      with token_owners as (
        select upper(t->>'mint') mint,count(*) owners
        from rwabit.eligible_asset a
        cross join lateral jsonb_array_elements(a.tokens) t
        group by upper(t->>'mint')
      )
      select a.id asset,a.symbol,t token,c.data proof,m.data market
      from rwabit.control c
      join rwabit.eligible_asset a on a.id=c.data->>'asset'
      cross join lateral jsonb_array_elements(a.tokens) t
      join token_owners o on o.mint=upper(t->>'mint') and o.owners=1
      join rwabit.eligible_market m on m.asset=a.id
        and m.mint=t->>'mint' and m.venue=c.data->>'dex'
        and m.data->>'kind'='DEX'
        and m.data->>'coin'=t->>'id'
        and m.data->>'pool'=c.data->>'pool'
        and m.data->>'quoteId' in ('usd-coin','tether')
        and m.data->>'quoteId'=c.data->>'quoteId'
        and m.data->>'issuer'=c.data->>'issuer'
        and ((c.data->>'quoteId'='usd-coin' and c.data->>'quote'=${stableMints["usd-coin"].mint})
          or (c.data->>'quoteId'='tether' and c.data->>'quote'=${stableMints.tether.mint}))
      where c.id like 'dex-pool:%'
        and (c.data->>'verified')::bigint>${Date.now() - 7 * 86_400_000}
        and c.data->>'base'=t->>'mint'
        and c.data->>'coin'=t->>'id'
        and c.data->>'issuer'=t->>'issuer'
      order by a.tier,c.at desc,(c.data->>'quoteId'<>'usd-coin'),a.id,t->>'mint'
      limit 100`;
    const catalogRows = await db<ProbeToken[]>`
      with token_owners as (
        select upper(t->>'mint') mint,count(*) owners
        from rwabit.eligible_asset a
        cross join lateral jsonb_array_elements(a.tokens) t
        group by upper(t->>'mint')
      )
      select a.id asset,a.symbol,t token
      from rwabit.eligible_asset a
      cross join lateral jsonb_array_elements(a.tokens) t
      join token_owners o on o.mint=upper(t->>'mint') and o.owners=1
      where t->>'id' is not null and t->>'mint' is not null and t->>'issuer' is not null
      order by a.tier,a.id,t->>'id'`;
    const catalogTokens = new Map<string, ProbeToken>();
    for (const row of catalogRows) {
      const parsed = z
        .object({
          id: z.string(),
          mint: z.string(),
          issuer: z.string(),
          symbol: z.string(),
          issuerName: z.string().optional(),
        })
        .safeParse(row.token);
      if (
        !parsed.success ||
        !isAddress(parsed.data.mint) ||
        catalogTokens.has(parsed.data.mint)
      )
        continue;
      catalogTokens.set(parsed.data.mint, {
        asset: row.asset,
        symbol: row.symbol,
        token: { ...parsed.data, issuerName: parsed.data.issuerName ?? "" },
      });
    }
    const owners = new Map<string, Candidate>();
    for (const row of localRows) {
      const parsed = z
        .object({
          id: z.string(),
          mint: z.string(),
          issuer: z.string(),
          symbol: z.string(),
          issuerName: z.string().optional(),
        })
        .safeParse(row.token);
      if (
        !parsed.success ||
        !isAddress(parsed.data.mint) ||
        !isAddress(row.proof.pool) ||
        owners.has(parsed.data.mint)
      )
        continue;
      owners.set(parsed.data.mint, {
        ...row,
        token: { ...parsed.data, issuerName: parsed.data.issuerName ?? "" },
        market: row.market,
      });
    }
    const candidates = [...owners.values()].slice(0, 50);
    const candidateMints = new Set(candidates.map((c) => c.token.mint));
    const targets: ProbeToken[] = [
      ...candidates,
      ...[...catalogTokens.values()]
        .filter((row) => !candidateMints.has(row.token.mint))
        .slice(0, Math.max(0, 50 - candidates.length)),
    ];
    const perMintSamples = candidates.slice(0, 3);
    const tradeSamples = candidates
      .filter((c) => c.proof.quoteId in stableMints)
      .slice(0, 4);
    report.sampleSymbols = [
      ...new Set(candidates.map((c) => c.token.symbol ?? c.symbol)),
    ];
    report.cohort = {
      exactVerifiedMints: candidates.length,
      eligibleMintTargets: targets.length,
      catalogUniqueMints: catalogTokens.size,
      poolPageSamples: perMintSamples.map((c) => c.token.symbol ?? c.symbol),
      actualComparableTradeSamples: tradeSamples.map(
        (c) => c.token.symbol ?? c.symbol,
      ),
    };

    const candidateByResource = new Map(
      [...catalogTokens.values()].map((c) => ["solana_" + c.token.mint, c]),
    );
    const proofStats = (
      rows: unknown[],
      includedRaw: unknown[] = [],
      tokenMap = candidateByResource,
    ) => {
      const included = includedResources.safeParse(includedRaw);
      let candidatePoolRows = 0;
      let accepted = 0;
      let rejected = 0;
      const rejection = {
        malformed: 0,
        otherNetwork: 0,
        unmapped: 0,
        unsupportedQuote: 0,
        identityConflict: 0,
      };
      const proofs: PoolProof[] = [];
      const hints = new Set<string>();
      for (const raw of rows) {
        const identity = poolIdentity.safeParse(raw);
        if (!identity.success) {
          rejection.malformed++;
          continue;
        }
        const rels = [
          identity.data.relationships.base_token.data.id,
          identity.data.relationships.quote_token.data.id,
        ];
        if (!rels.every((id) => id.startsWith("solana_"))) {
          rejection.otherNetwork++;
          continue;
        }
        const related = [...new Set(rels)]
          .map((id) => tokenMap.get(id))
          .filter((value): value is ProbeToken => value !== undefined);
        if (!related.length) {
          rejection.unmapped++;
          continue;
        }
        candidatePoolRows++;
        let rowAccepted = false;
        for (const candidate of related) {
          const proof = poolProof(
            raw,
            candidate.asset,
            candidate.token,
            "dex-verification",
            Date.now(),
            included.success ? included.data : [],
          );
          if (proof) {
            proofs.push(proof);
            rowAccepted = true;
          }
        }
        if (rowAccepted) accepted++;
        else {
          rejected++;
          if (
            !rels.some((id) =>
              Object.values(stableMints).some((q) => id === "solana_" + q.mint),
            )
          )
            rejection.unsupportedQuote++;
          else rejection.identityConflict++;
        }
        if (
          isAddress(identity.data.attributes.address) &&
          (rowAccepted ||
            rels.some((id) =>
              Object.values(stableMints).some((q) => id === "solana_" + q.mint),
            ))
        )
          hints.add(identity.data.attributes.address);
      }
      return {
        candidatePoolRows,
        accepted,
        rejected,
        proofs,
        hints,
        rejection,
      };
    };

    if (!targets.length || !candidates.length)
      throw Error("No representative DEX coverage");
    const [quota] = await db`
      select checked from rwabit.quota
      where period_end>now() order by period desc limit 1`;
    if (
      !quota?.checked ||
      Date.now() - new Date(quota.checked).getTime() > 30 * 60_000
    )
      await request("/key");

    // The category endpoint is a single global page, so compare exact local
    // candidate/quote proofs and record rejected candidate-related rows.
    const category = poolList.parse(
      await request(
        "/onchain/categories/tokenized-stocks/pools?include=base_token,quote_token,dex&page=1",
      ),
    );
    if (category.data.length > 20) throw Error("Unexpected category page size");
    const categoryStats = proofStats(category.data, category.included);
    report.category = {
      pools: category.data.length,
      catalogPoolRows: categoryStats.candidatePoolRows,
      catalogExactStableQuoteProofs: categoryStats.accepted,
      catalogRowsRejectedByExactProof: categoryStats.rejected,
      rejection: categoryStats.rejection,
    };

    const mintList = targets.map((c) => c.token.mint);
    let tokenRaw = multiTokens.parse({ data: [] as unknown[] });
    if (mintList.length) {
      tokenRaw = multiTokens.parse(
        await request(
          "/onchain/networks/solana/tokens/multi/" +
            mintList.join(",") +
            "?include=top_pools",
        ),
      );
    }
    const tokenMatches = new Map<string, z.infer<typeof tokenResource>>();
    const duplicateTokenMints = new Set<string>();
    for (const raw of tokenRaw.data) {
      const parsed = tokenResource.safeParse(raw);
      if (!parsed.success) continue;
      const mint = parsed.data.attributes.address;
      if (tokenMatches.has(mint)) duplicateTokenMints.add(mint);
      tokenMatches.set(mint, parsed.data);
    }
    let exactTokenMints = 0;
    const tokenHints = new Set<string>();
    for (const candidate of targets) {
      const row = tokenMatches.get(candidate.token.mint);
      if (
        row &&
        !duplicateTokenMints.has(candidate.token.mint) &&
        row.id === "solana_" + candidate.token.mint &&
        row.attributes.address === candidate.token.mint &&
        (row.attributes.coingecko_coin_id == null ||
          row.attributes.coingecko_coin_id === candidate.token.id)
      ) {
        exactTokenMints++;
        for (const pool of row.relationships?.top_pools?.data ?? []) {
          if (pool.id.startsWith("solana_") && isAddress(pool.id.slice(7)))
            tokenHints.add(pool.id.slice(7));
        }
      }
    }
    const includedPools = tokenRaw.included ?? [];
    const tokenStats = proofStats(includedPools);
    report.tokenMulti = {
      requested: mintList.length,
      returned: tokenRaw.data.length,
      exactTokenMints,
      duplicateTokenMints: duplicateTokenMints.size,
      includedTopPools: includedPools.length,
      candidatePoolRows: tokenStats.candidatePoolRows,
      exactStableQuoteProofs: tokenStats.accepted,
      candidateRowsRejectedByExactProof: tokenStats.rejected,
    };

    // Megafilter's address dimension targets the quote-token side. Keep the
    // request cohort aligned with the token-multi sample and verify both sides
    // of every returned pool locally.
    let megaStats = proofStats([]);
    try {
      const megafilter = poolList.parse(
        await request(
          "/onchain/pools/megafilter?networks=solana&quote_token_addresses=" +
            mintList.join(",") +
            "&include=base_token,quote_token,dex,network&page=1",
        ),
      );
      if (megafilter.data.length > 20)
        throw Error("Unexpected megafilter page size");
      megaStats = proofStats(megafilter.data, megafilter.included);
      report.megafilter = {
        requestedQuoteMints: mintList.length,
        pools: megafilter.data.length,
        candidatePoolRows: megaStats.candidatePoolRows,
        exactStableQuoteProofs: megaStats.accepted,
        candidateRowsRejectedByExactProof: megaStats.rejected,
      };
    } catch (error) {
      const reason = safeReason(error);
      if (
        ![
          "Provider HTTP 400",
          "Provider HTTP 404",
          "Provider HTTP 422",
        ].includes(reason)
      )
        throw error;
      report.megafilter = { unavailable: reason };
    }

    const perMint: Record<string, unknown>[] = [];
    const perMintPoolHints = new Set<string>();
    for (const candidate of perMintSamples) {
      const body = poolList.parse(
        await request(
          "/onchain/networks/solana/tokens/" +
            candidate.token.mint +
            "/pools?include=base_token,quote_token,dex&page=1",
        ),
      );
      if (body.data.length > 20) throw Error("Unexpected token pool page size");
      const stats = proofStats(body.data, body.included);
      for (const hint of stats.hints) perMintPoolHints.add(hint);
      const baseline = candidates.filter(
        (c) => c.token.mint === candidate.token.mint,
      );
      const knownPool = candidate.proof.pool;
      perMint.push({
        symbol: candidate.token.symbol ?? candidate.symbol,
        pools: body.data.length,
        candidatePoolRows: stats.candidatePoolRows,
        exactStableQuoteProofs: stats.accepted,
        candidateRowsRejectedByExactProof: stats.rejected,
        canonicalPoolInPage: body.data.some((raw) => {
          const parsed = poolIdentity.safeParse(raw);
          return parsed.success && parsed.data.attributes.address === knownPool;
        }),
        baselinePool: baseline[0]?.proof.pool ?? null,
      });
    }
    report.perMintPoolPages = perMint;

    const tradeReports: Record<string, unknown>[] = [];
    const tradeHints = new Set<string>();
    const captures: {
      candidate: Candidate;
      observed: string;
      body: ReturnType<typeof tradeCache>;
    }[] = [];
    for (const candidate of tradeSamples) {
      const body = tradeCache(
        await request(
          "/onchain/networks/solana/tokens/" +
            candidate.token.mint +
            "/trades?trading_period=1d&include_anomalous=false&per_page=100",
        ),
      );
      const observed = new Date().toISOString();
      captures.push({ candidate, observed, body });
      const normalized = tradesOf(
        body,
        candidate.asset,
        candidate.token,
        [candidate.proof],
        observed,
        60,
      );
      for (const hint of normalized.hints) tradeHints.add(hint.pool);
      const rows = tradeRows.parse(body).data;
      const baseline = candidate.market;
      const quotePeers = normalized.legs.filter(
        (leg) => leg.quoteId === baseline.quoteId,
      );
      const venuePeers = quotePeers.filter(
        (leg) => leg.venue === baseline.venue,
      );
      tradeReports.push({
        symbol: candidate.token.symbol ?? candidate.symbol,
        exactPoolProofs: 1,
        rows: rows.length,
        verifiedFreshMarkets: normalized.legs.length,

        exactPoolHints: normalized.hints.length,
        partial: normalized.partial,
        baseline: {
          fresh: usable(baseline, Date.now()),
          quoteId: baseline.quoteId,
          venue: baseline.venue,
          ageMs: Number.isFinite(Date.parse(baseline.at))
            ? Math.max(0, Date.now() - Date.parse(baseline.at))
            : null,
        },
        tradeCoverage: {
          freshTradePresent: normalized.legs.length > 0,
          sameQuoteTradePresent: quotePeers.length > 0,
          sameVenueAndQuoteTradePresent: venuePeers.length > 0,
        },
        normalized: normalized.legs.map((leg) => ({
          pool: leg.pool,
          venue: leg.venue,
          quoteId: leg.quoteId,
          nativePrice: leg.nativePrice,
          price: leg.price,
          at: leg.at,
        })),
      });
    }
    report.tokenTrades = {
      requested: tradeReports.length,
      candidates: tradeReports,
    };

    // Preserve every canonical baseline address before filling with discovered
    // hints so the 50-address verification request cannot evict the samples.
    const allHints = new Set<string>([
      ...candidates.map((c) => c.proof.pool),
      ...tradeHints,
      ...categoryStats.hints,
      ...tokenHints,
      ...tokenStats.hints,
      ...megaStats.hints,
      ...perMintPoolHints,
    ]);
    const poolAddresses = [...allHints].slice(0, 50);
    const batch = poolList.parse(
      await request(
        "/onchain/networks/solana/pools/multi/" +
          poolAddresses.join(",") +
          "?include=base_token,quote_token,dex",
      ),
    );
    const batchStats = proofStats(batch.data, batch.included);
    const verifiedCanonical = candidates.filter((candidate) =>
      batchStats.proofs.some(
        (proof) =>
          proof.pool === candidate.proof.pool &&
          proof.quote === candidate.proof.quote &&
          proof.dex === candidate.proof.dex,
      ),
    ).length;
    report.poolMulti = {
      requestedHintsAndBaselines: poolAddresses.length,
      returned: batch.data.length,
      exactStableQuoteProofs: batchStats.accepted,
      candidateRowsRejectedByExactProof: batchStats.rejected,
      canonicalBaselinePoolsReverified: verifiedCanonical,
    };

    report.tradeComparison = await Promise.all(
      captures.map(async ({ candidate, observed, body }) => {
        const evidenceByPool = new Map(
          [candidate.proof, ...batchStats.proofs].map((proof) => [
            proof.pool,
            proof,
          ]),
        );
        const now = Date.now();
        const fresh = tradesOf(
          body,
          candidate.asset,
          candidate.token,
          [...evidenceByPool.values()],
          observed,
          60,
          new Date(now).toISOString(),
        ).legs;
        const [asset] = await db<
          { data: Asset }[]
        >`select data from rwabit.eligible_asset where id=${candidate.asset}`;
        const hosted = await db<
          { data: Leg }[]
        >`select data from rwabit.eligible_market where asset=${candidate.asset}
        and (data->>'kind'='CEX' or ${currentDexLeg(db, db`data`)})
        and data->>'venue'<>'ondo_global_markets' and data->>'coin'=${candidate.token.id} limit 100`;
        const selected = new Map(
          [...hosted.map((row) => row.data), ...fresh].map((leg) => [
            leg.id,
            leg,
          ]),
        );
        const accepted = asset
          ? pairs(asset.data, [...selected.values()], false, now).filter(
              (r) =>
                r.mode === "exchange" &&
                [r.low, r.high].some((l) => l.source === "onchain-trade"),
            )
          : [];
        return {
          symbol: candidate.token.symbol,
          freshMarkets: fresh.length,
          displayableRoutes: accepted.length,
          freshSameQuotePeers: hosted.filter(
            ({ data: l }) =>
              usable(l, now) &&
              fresh.some(
                (f) => f.quoteId === l.quoteId && f.family !== l.family,
              ),
          ).length,
        };
      }),
    );
    return finish();
  } catch (error) {
    return finish(safeReason(error));
  }
}
