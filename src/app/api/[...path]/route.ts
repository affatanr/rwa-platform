import { displayApproved } from "@/lib/tradfi";
import { stockPage, stockHistory } from "@/db/stock";
import { watchlist } from "@/db/watchlist";
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "@solana/addresses";
import {
  summary,
  ReadCache,
  independentMarkets,
  pagination,
  venues,
  opportunities,
  catalogPage,
  asset,
  route,
  history,
  aggregate,
} from "@/db/reads";
import type { IssuerDetail } from "@/lib/cross-types";
import {
  currentIssuerDetail,
  issuerDetail,
  issuerSeries,
  issuerPage,
} from "@/db/cross-issuer";
import { coverageSchema } from "@/db/readiness";
import { cacheTTL, guardWebRead, ReadBudgetExceeded } from "@/db/egress";
import { sql } from "@/db/client";
import { balances } from "@/lib/portfolio";
import type { Token, Leg } from "@/lib/model";
export const dynamic = "force-dynamic";
const cache = new ReadCache(400, 8 * 1024 * 1024);
const hits = new Map<string, { until: number; hits: number }>();
let readiness:
  { until: number; value: ReturnType<typeof coverageSchema> } | undefined;
function coverage() {
  if (!readiness || readiness.until < Date.now()) {
    const value = coverageSchema(sql()).catch((error) => {
      if (readiness?.value === value) readiness = undefined;
      throw error;
    });
    readiness = { value, until: Date.now() + 15000 };
  }
  return readiness.value;
}
function pendingRead(path: string[], params: URLSearchParams) {
  const [kind, id, part] = path;
  const headers = {
    "X-RWAbit-Coverage": "pending",
    "Cache-Control": "no-store",
  };
  const state = { coverage: "pending" };
  if (!id) {
    if (kind === "health")
      return NextResponse.json(
        { status: "awaiting_coverage", ...state },
        { headers },
      );
    if (kind === "overview")
      return NextResponse.json(
        {
          ...state,
          stocks: null,
          venues: null,
          opportunities: null,
          highest: null,
          asOf: null,
          scanned: null,
          partial: null,
        },
        { headers },
      );
    if (kind === "quotes" || kind === "venues")
      return NextResponse.json([], { headers });
    if (kind === "assets" || kind === "opportunities") {
      const { page, pageSize } = pagination(params);
      return NextResponse.json(
        { ...state, items: [], total: 0, page, pageSize },
        { headers },
      );
    }
    if (kind === "watchlist" || kind === "portfolio")
      return NextResponse.json({ ...state, items: [] }, { headers });
  }
  if (
    (kind === "assets" ||
      kind === "opportunities" ||
      kind === "cross-issuer") &&
    id &&
    (!part || part === "history")
  )
    return NextResponse.json(
      { ...state, error: "Verified coverage is pending" },
      { status: 503, headers: { ...headers, "Retry-After": "15" } },
    );
  return NextResponse.json(
    { error: "Unavailable or expired" },
    { status: 404, headers },
  );
}
function limited(k: string, limit: number) {
  const now = Date.now();
  let e = hits.get(k);
  if (!e || e.until <= now) {
    if (hits.size >= 3000) hits.delete(hits.keys().next().value!);
    e = { until: now + 60000, hits: 0 };
    hits.set(k, e);
  }
  return ++e.hits > limit;
}
async function lookup(path: string[], p: URLSearchParams) {
  const [kind, id, part] = path;
  if (kind === "tradfi" && id && part === "history") return stockHistory(id, p);
  if (kind === "overview" && !id) return summary();
  if (kind === "health" && !id) {
    return { status: "available" };
  }
  if (kind === "quotes" && !id)
    return sql()`select distinct data->>'quoteId' as id,data->>'quote' as symbol from ${independentMarkets()} im order by 2,1`;
  if (kind === "venues" && !id) return venues();
  if (kind === "cross-issuer" && id)
    return !part
      ? issuerDetail(id)
      : part === "history"
        ? issuerSeries(id, p.get("quote"), p.get("range"))
        : null;
  if (kind === "opportunities")
    return !id
      ? opportunities(p)
      : !part
        ? route(id)
        : part === "history"
          ? history(id, p.get("range") || "1h")
          : null;
  if (kind === "assets")
    return !id
      ? catalogPage(p)
      : !part
        ? asset(id)
        : part === "history"
          ? aggregate(id)
          : null;
  if (kind === "watchlist" && !id) return watchlist(p);
  if (kind === "portfolio" && !id) {
    const owner = p.get("address")!;
    const amounts = await balances(owner);
    if (!amounts.size) return { items: [] };
    const mints = [...amounts.keys()];
    const db = sql();
    const known = await db`with mapped as (
 select a.id as asset,a.name,a.symbol,a.data->>'image' image,t as token,count(*) over(partition by t->>'mint') as matches from rwabit.eligible_asset a cross join lateral jsonb_array_elements(a.tokens) t where t->>'mint'=any(${db.array(mints)}::text[])
 ) select m.asset,m.name,m.symbol,m.image,m.token,top.data as high from mapped m left join lateral (
 select data from ${independentMarkets()} im where mint=m.token->>'mint' and asset=m.asset and (data->>'flag')::boolean=false
 and data->>'mint'=m.token->>'mint' and data->>'issuer'=m.token->>'issuer' and data->>'coin'=m.token->>'id'
 and (data->>'price')::numeric>0 and coalesce((data->>'fetched')::timestamptz,now())<=now()+interval '30 seconds' and
 (data->>'at')::timestamptz between now()-interval '15 minutes' and now()+interval '30 seconds' and
 observed between now()-greatest(300,2*(data->>'interval')::int)*interval '1 second' and now()+interval '30 seconds'
 order by (data->>'price')::numeric desc,id limit 1
 ) top on true where m.matches=1 order by m.asset,m.token->>'mint' limit 1001`;
    return {
      partial: known.length > 1000,
      items: known.slice(0, 1000).map((r) => {
        const t = r.token as Token;
        const high = r.high as Leg | null;
        const quantity = amounts.get(t.mint)!;
        return {
          asset: r.asset,
          assetSymbol: r.symbol,
          assetName: r.name,
          assetImage: r.image,
          token: t,
          quantity: quantity.toString(),
          high,
          value: high ? quantity.times(high.price).toString() : null,
        };
      }),
    };
  }
  return null;
}
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path } = await params;
  // Unknown query parameters must not turn polling into a new DB read.
  const [kind, id, part] = path;
  const scanner = [
    "mode",
    "page",
    "pageSize",
    "priority",
    "quote",
    "hideLow",
    "status",
    "asset",
    "ids",
    "q",
    "exclude",
    "groups",
    "issuer",
    "minSpread",
    "minVolume",
    "minDepth",
    "minDuration",
    "age",
    "sort",
    "dir",
    "history",
    "direction",
  ];
  const allowed = new Set(
    kind === "portfolio"
      ? ["address"]
      : kind === "watchlist"
        ? ["ids", "kind"]
        : kind === "tradfi"
          ? part === "history"
            ? ["market", "range"]
            : ["sort", "dir"]
          : kind === "cross-issuer"
            ? part === "history"
              ? ["quote", "range"]
              : []
            : kind === "opportunities"
              ? !id
                ? scanner
                : part === "history"
                  ? ["range"]
                  : []
              : kind === "assets" && !id
                ? [
                    "q",
                    "ids",
                    "priority",
                    "issuer",
                    "sort",
                    "dir",
                    "page",
                    "pageSize",
                  ]
                : [],
  );
  const p = new URLSearchParams();
  for (const [key, value] of req.nextUrl.searchParams)
    if (allowed.has(key) && !p.has(key)) p.set(key, value);
  p.sort();
  const privateRead = path[0] === "portfolio",
    ip =
      process.env.TRUST_PROXY === "true"
        ? req.headers.get("x-real-ip")?.slice(0, 64) || "local"
        : "local";
  if (path.length > 3 || req.url.length > 12000)
    return NextResponse.json({ error: "Request too long" }, { status: 400 });
  if (privateRead && !isAddress(p.get("address") || ""))
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  if (limited((privateRead ? "wallet:" : "read:") + ip, privateRead ? 12 : 180))
    return NextResponse.json(
      { error: "Please retry shortly" },
      { status: 429 },
    );
  const key =
    req.nextUrl.pathname +
    "?" +
    (privateRead ? p.get("address") : p.toString());
  try {
    const stocks =
      (path.length === 1 &&
        path[0] === "opportunities" &&
        p.get("mode") === "tradfi") ||
      (path.length === 2 && path[0] === "tradfi");
    if ((await coverage()) === "pending") {
      if (stocks || path[0] === "tradfi")
        return NextResponse.json(
          { error: "Awaiting coverage" },
          {
            status: 503,
            headers: {
              "X-RWAbit-Coverage": "pending",
              "Cache-Control": "no-store",
            },
          },
        );
      return pendingRead(path, p);
    }
    if (path[0] === "tradfi" && path[2] === "history" && !displayApproved())
      return NextResponse.json(
        { error: "Unavailable or expired" },
        {
          status: 404,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    if (stocks)
      return NextResponse.json(await stockPage(p, path[1]), {
        headers: {
          "X-RWAbit-Coverage": "ready",
          "Cache-Control": "private, no-store",
        },
      });

    // Reevaluate comparison freshness on every scanner request while sharing
    // the underlying observation snapshot across all filters.
    if (
      path.length === 1 &&
      path[0] === "opportunities" &&
      p.get("mode") === "issuer"
    )
      return NextResponse.json(await issuerPage(p), {
        headers: { "X-RWAbit-Coverage": "ready", "Cache-Control": "no-store" },
      });
    const detail = path.length === 2 && path[0] === "cross-issuer";
    const stored = await cache.get(
      key,
      privateRead
        ? 20000
        : ["venues", "quotes"].includes(path[0])
          ? Math.max(120000, cacheTTL())
          : Math.min(12000, cacheTTL()),
      () => {
        if (path[0] !== "health") guardWebRead(sql());
        return lookup(path, p);
      },
    );
    const result =
      detail && stored ? currentIssuerDetail(stored as IssuerDetail) : stored;
    return NextResponse.json(result ?? { error: "Unavailable or expired" }, {
      status: result == null ? 404 : 200,
      headers: {
        "X-RWAbit-Coverage": "ready",
        "Cache-Control":
          privateRead ||
          detail ||
          path[0] === "watchlist" ||
          path[0] === "tradfi"
            ? "private, no-store"
            : "public, max-age=5, s-maxage=5",
      },
    });
  } catch (error) {
    if (error instanceof ReadBudgetExceeded)
      return NextResponse.json(
        { error: "Please retry shortly" },
        {
          status: 429,
          headers: { "Retry-After": "60", "Cache-Control": "no-store" },
        },
      );
    return NextResponse.json(
      {
        error: privateRead
          ? "Wallet data temporarily unavailable"
          : "Stored market data temporarily unavailable",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
