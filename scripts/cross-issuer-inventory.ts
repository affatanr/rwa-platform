// Operator-only export. No provider imports, requests, leases or database writes.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { connect, identity } from "../src/db/client";
import { coverageSchema } from "../src/db/readiness";
import { issuerFacility } from "../src/lib/venues";
import { stableMints } from "../src/worker/quotes";
import { supportedIssuers } from "../src/worker/eligibility";

type Product = {
  asset: string;
  coin: string;
  mint: string;
  issuer: string;
  issuerName: string;
  symbol: string;
};
type Market = {
  id: string;
  asset: string;
  mint: string;
  venue: string;
  coin: string;
  issuer: string;
  symbol: string;
  name: string;
  kind: string;
  quote: string;
  quoteId: string;
  pool: string | null;
  baseAlias: string | null;
  quoteAlias: string | null;
  price: string | null;
  nativePrice: string | null;
  source: string | null;
  tradedAt: string;
  fetchedAt: string | null;
  observedAt: string;
  flag: boolean | null;
  eligible: boolean;
};
type Proof = {
  asset: string;
  coin: string;
  issuer: string;
  base: string;
  quote: string;
  quoteId: string;
  pool: string;
  dex: string;
  source: string | null;
  verified: number;
  current: boolean;
};
type Venue = {
  id: string;
  kind: string;
  names: Set<string>;
  evidence: Set<string>;
  issuers: Set<string>;
  coins: Set<string>;
  marketIds: Set<string>;
  pools: Set<string>;
  cachedAt: string | null;
  verifiedHost: string | null;
  totalStoredMarketCount: number;
};
const outputPath = ".local/cross-issuer-research-inventory.json";
const tickerCandidates = [
  "/rwas/{asset}/tickers",
  "/coins/{coin}/tickers",
  "/exchanges/{venue}/tickers",
];
const configuredEndpoints = [
  ...tickerCandidates,
  "/onchain/networks/solana/tokens/{mint}/trades",
  "/onchain/networks/solana/tokens/{mint}/pools",
  "/onchain/networks/solana/tokens/multi/{mints}",
  "/onchain/networks/solana/pools/multi/{pools}",
  "/onchain/categories/{category}/pools",
];
// Proofs store an endpoint, never export an arbitrary URL or unknown query field.
function endpoint(value: string | null) {
  if (value === "pools/multi" || value === "pools/multi from hint")
    return "/onchain/networks/solana/pools/multi/{pools}";
  if (value === "tokens/multi top pools")
    return "/onchain/networks/solana/tokens/multi/{mints}?include=top_pools";
  if (value === "pool-category")
    return "/onchain/categories/tokenized-stocks/pools";
  if (
    !value ||
    !/^\/onchain\/(?:networks\/solana\/(?:tokens|pools)\/|categories\/)/.test(
      value,
    )
  )
    return null;
  const [path, query] = value.split("?");
  if (!/^\/[a-zA-Z0-9_/,.-]+$/.test(path)) return null;
  const allowed = new URLSearchParams();
  const params = new URLSearchParams(query);
  for (const key of ["page", "include"]) {
    const v = params.get(key);
    if (v && /^[a-zA-Z0-9_,.-]+$/.test(v)) allowed.set(key, v);
  }
  return path + (allowed.size ? "?" + allowed.toString() : "");
}
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const counts = (values: string[]) =>
  Object.fromEntries(
    sorted(values).map((key) => [key, values.filter((v) => v === key).length]),
  );

async function main() {
  const db = connect();
  try {
    await identity(process.env.DATABASE_URL, db);
    const inventory = await db.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        if ((await coverageSchema(tx as unknown as typeof db)) !== "ready")
          throw Error("Coverage schema is required");
        // JSON columns are projected explicitly: control can also contain secrets
        // or operational payloads, none of which belong in a research export.
        const [snapshot] = await tx`select now() as at`;
        const [storedTotals] = await tx`select
          (select count(*)::int from rwabit.market) as "marketRows",
          (select count(*)::int from rwabit.control where id like 'dex-pool:%') as "poolProofRows"`;
        const storedVenues = await tx`select venue as id,data->>'kind' kind,
          data->>'name' name,count(*)::int as count from rwabit.market
          group by venue,data->>'kind',data->>'name' order by venue`;
        const proofVenues = await tx`select distinct data->>'dex' id
          from rwabit.control where id like 'dex-pool:%'`;
        const assets =
          await tx`select a.id,a.name,a.symbol,a.mapped,a.scanned,a.partial,
        a.data->'listing'->>'security' as security,
        a.data->'listing'->>'exchange' as exchange,
        a.data->'listing'->>'asOf' as "listingAsOf",
        a.data->'listing'->>'expires' as "listingExpires",
        exists(select 1 from rwabit.eligible_asset e where e.id=a.id) as eligible
        from rwabit.asset a where a.verified order by a.id`;
        const products = await tx<
          Product[]
        >`select a.id asset,t->>'id' coin,t->>'mint' mint,
        t->>'issuer' issuer,t->>'issuerName' as "issuerName",t->>'symbol' symbol
        from rwabit.asset a cross join lateral jsonb_array_elements(a.tokens) t
        where a.verified order by a.id,t->>'issuer',t->>'id',t->>'mint'`;
        const markets = await tx<Market[]>`select m.id,m.asset,m.mint,m.venue,
        m.data->>'coin' coin,m.data->>'issuer' issuer,m.data->>'symbol' symbol,
        m.data->>'name' name,m.data->>'kind' kind,m.data->>'quote' quote,
        m.data->>'quoteId' as "quoteId",m.data->>'pool' pool,
        m.data->>'baseAlias' as "baseAlias",m.data->>'quoteAlias' as "quoteAlias",
        m.data->>'price' price,m.data->>'nativePrice' as "nativePrice",
        m.data->>'source' source,m.data->>'at' as "tradedAt",
        m.data->>'fetched' as "fetchedAt",m.observed as "observedAt",
        (m.data->>'flag')::boolean flag,
        exists(select 1 from rwabit.eligible_market e where e.id=m.id) as eligible
        from rwabit.market m where exists(select 1 from rwabit.asset a
          cross join lateral jsonb_array_elements(a.tokens) t
          where a.verified and a.id=m.asset and t->>'id'=m.data->>'coin'
          and t->>'issuer'=m.data->>'issuer' and t->>'mint'=m.mint)
        order by m.id`;
        const proofs = await tx<
          Proof[]
        >`select data->>'asset' asset,data->>'coin' coin,
        data->>'issuer' issuer,data->>'base' base,data->>'quote' quote,
        data->>'quoteId' as "quoteId",data->>'pool' pool,data->>'dex' dex,
        data->>'source' source,(data->>'verified')::bigint verified,
        (data->>'verified')::bigint>extract(epoch from now()-interval '7 days')*1000
          and (data->>'verified')::bigint<=extract(epoch from now())*1000 as current
        from rwabit.control c where c.id like 'dex-pool:%'
          and exists(select 1 from rwabit.asset a
            cross join lateral jsonb_array_elements(a.tokens) t
            where a.verified and a.id=c.data->>'asset' and t->>'id'=c.data->>'coin'
              and t->>'issuer'=c.data->>'issuer' and t->>'mint'=c.data->>'base')
        order by c.id`;
        const cachedCex = await tx`select substring(id from 7) id,at,
        data->>'host' host from rwabit.control
        where id like 'venue:%' and data->>'kind'='CEX' order by id`;
        const dexRegistry = await tx`select d.key id,d.value name,c.at
        from rwabit.control c cross join lateral jsonb_each_text(c.data) d
        where c.id='solana-dexes-v2' order by d.key`;
        const endpointAttempts =
          await tx`select substring(c.id from 11) period,c.at,
        e.key endpoint,e.value::bigint attempts
        from rwabit.control c cross join lateral jsonb_each_text(c.data) e
        where c.id like 'endpoints:%' and e.key in
          ('rwaTickers','coinTickers','exchangeBatch','dexTokenTrades','poolBatch',
           'poolCategory','tokenBatch','poolDiscovery','poolFilter','chart','metadata','key')
        order by c.id,e.key`;
        const venues = new Map<string, Venue>();
        function venue(
          id: string,
          kind: string,
          evidence: string,
          name?: string,
        ) {
          let v = venues.get(id);
          if (!v) {
            v = {
              id,
              kind,
              names: new Set(),
              evidence: new Set(),
              issuers: new Set(),
              coins: new Set(),
              marketIds: new Set(),
              pools: new Set(),
              cachedAt: null,
              verifiedHost: null,
              totalStoredMarketCount: 0,
            };
            venues.set(id, v);
          }
          if (name) v.names.add(name);
          v.evidence.add(evidence);
          return v;
        }
        for (const v of storedVenues)
          venue(
            v.id,
            v.kind,
            "stored-venue-metadata",
            v.name,
          ).totalStoredMarketCount += v.count;
        for (const v of proofVenues) venue(v.id, "DEX", "stored-proof-venue");
        for (const m of markets) {
          const v = venue(m.venue, m.kind, "stored-market", m.name);
          v.issuers.add(m.issuer);
          v.coins.add(m.coin);
          v.marketIds.add(m.id);
        }
        for (const p of proofs) {
          const v = venue(p.dex, "DEX", "stored-pool-proof");
          v.issuers.add(p.issuer);
          v.coins.add(p.coin);
          v.pools.add(p.pool);
        }
        for (const c of cachedCex) {
          const v = venue(c.id, "CEX", "verified-venue-cache");
          v.cachedAt = c.at;
          v.verifiedHost =
            typeof c.host === "string" && /^[a-zA-Z0-9.-]+$/.test(c.host)
              ? c.host
              : null;
        }
        for (const d of dexRegistry)
          venue(d.id, "DEX", "cached-solana-dex-registry", d.name).cachedAt =
            d.at;
        const productMarkets = (p: Product) =>
          markets.filter(
            (m) =>
              m.asset === p.asset &&
              m.coin === p.coin &&
              m.mint === p.mint &&
              m.issuer === p.issuer,
          );
        const candidates = markets.filter(
          (m) =>
            m.eligible &&
            m.venue !== issuerFacility &&
            Object.hasOwn(stableMints, m.quoteId),
        );
        const sharedQuotes = Object.values(
          Object.groupBy(candidates, (m) => m.asset + "|" + m.quoteId),
        ).filter(
          (list): list is Market[] =>
            !!list && new Set(list.map((m) => m.issuer)).size > 1,
        );
        return {
          version: 1,
          exportedAt: snapshot.at,
          scope:
            "Stored market eligibility denotes eligible_market membership. Public comparisons additionally require independent venues, canonical stable quotes, identity, proof, freshness and price checks.",
          limitations: [
            "Coverage reflects cached discovery only.",
            "Market and pool identities require verified product mappings. Unmapped legacy rows contribute only total counts and venue metadata.",
            "Prices retain their reported token units. Per-share equivalence is unknown.",
            "Ticker market snapshots do not retain the exact request endpoint. Candidates are configuration only.",
            "Pool proofs establish identity only. Expired proofs remain identified separately.",
            "An empty names array indicates a missing provider name.",
            "Endpoint attempt counters include failed requests.",
          ],
          configuration: {
            supportedIssuers,
            canonicalQuotes: stableMints,
            excludedIssuerFacility: issuerFacility,
            configuredEndpoints,
            tickerCandidates,
          },
          counts: {
            verifiedStocks: assets.length,
            currentlyEligibleStocks: assets.filter((a) => a.eligible).length,
            verifiedProducts: products.length,
            verifiedProductsWithoutStoredMarkets: products.filter(
              (p) => !productMarkets(p).length,
            ).length,
            totalStoredMarketRows: storedTotals.marketRows,
            totalStoredPoolProofRows: storedTotals.poolProofRows,
            storedMarkets: markets.length,
            multiIssuerStocks: new Set(
              products
                .filter((p) =>
                  products.some(
                    (q) => p.asset === q.asset && p.issuer !== q.issuer,
                  ),
                )
                .map((p) => p.asset),
            ).size,
            independentStableQuoteMarketsBeforeProofAndFreshness:
              candidates.length,
            multiIssuerStocksBeforeProofAndFreshness: new Set(
              sharedQuotes.map((m) => m[0].asset),
            ).size,
            sharedQuoteGroupsBeforeProofAndFreshness: sharedQuotes.length,
            venueTypes: counts([...venues.values()].map((v) => v.kind)),
            eligibleMarketViewRows: markets.filter((m) => m.eligible).length,
            storedMarketsByKind: counts(markets.map((m) => m.kind)),
            storedMarketsByQuote: counts(
              markets.map((m) => m.quoteId ?? "unknown"),
            ),
            storedMarketsByPriceSource: counts(
              markets.map((m) =>
                m.source === "onchain-trade"
                  ? "onchain-trade"
                  : "ticker-endpoint-unrecorded",
              ),
            ),
            storedPoolProofs: proofs.length,
            unexpiredPoolProofs: proofs.filter((p) => p.current).length,
            venues: venues.size,
            venuesWithMarkets: [...venues.values()].filter(
              (v) => v.marketIds.size,
            ).length,
            registryOnlyVenues: [...venues.values()].filter(
              (v) =>
                v.evidence.size === 1 &&
                v.evidence.has("cached-solana-dex-registry"),
            ).length,
          },
          stocks: assets,
          products: products.map((p) => ({
            ...p,
            marketIds: productMarkets(p).map((m) => m.id),
            poolAddresses: sorted(
              proofs
                .filter(
                  (q) =>
                    q.asset === p.asset &&
                    q.coin === p.coin &&
                    q.base === p.mint &&
                    q.issuer === p.issuer,
                )
                .map((q) => q.pool),
            ),
          })),
          venues: [...venues.values()]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((v) => ({
              coingeckoId: v.id,
              kind: v.kind,
              names: sorted(v.names),
              evidence: sorted(v.evidence),
              cachedAt: v.cachedAt,
              verifiedHost: v.verifiedHost,
              issuers: sorted(v.issuers),
              coins: sorted(v.coins),
              marketCount: v.marketIds.size,
              totalStoredMarketCount: v.totalStoredMarketCount,
              poolProofCount: v.pools.size,
            })),
          markets: markets.map((m) => ({
            ...m,
            pair: `${m.baseAlias ?? m.symbol}/${m.quoteAlias ?? m.quote}`,
            priceBasis:
              m.source === "onchain-trade"
                ? "executed-onchain-trade"
                : "reported-ticker-last",
            observedPriceEndpoint:
              m.source === "onchain-trade"
                ? `/onchain/networks/solana/tokens/${m.mint}/trades`
                : null,
          })),
          poolProofs: proofs.map(({ source, ...p }) => ({
            ...p,
            observedIdentityEndpoint: endpoint(source),
          })),
          endpointAttempts,
        };
      },
    );
    await mkdir(".local", { recursive: true, mode: 0o700 });
    const temporary = `${outputPath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(inventory) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, outputPath);
    console.log(JSON.stringify({ path: outputPath, counts: inventory.counts }));
  } finally {
    await db.end();
  }
}
main().catch(() => {
  // Database errors can contain connection details. Keep the CLI failure generic.
  console.error(
    "Inventory export stopped: database identity, schema, query or local file operation failed.",
  );
  process.exitCode = 1;
});
