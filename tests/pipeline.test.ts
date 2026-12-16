import { NextRequest } from "next/server";
import { GET } from "../src/app/api/[...path]/route";
import { stockStep } from "../src/worker/stock";
import { stockPage, stockHistory } from "../src/db/stock";
import { watchlist } from "../src/db/watchlist";
import { tradingDate } from "../src/lib/tradfi";
import { proof, rawPool } from "./pool-fixture";
import { beforeAll, afterAll, afterEach, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { beforeEach } from "vitest";
import { cycle } from "../src/worker/pipeline";
import { Provider } from "../src/worker/budget";
import {
  asset,
  catalogPage,
  history,
  opportunities,
  route,
  summary,
  venues,
} from "../src/db/reads";
import { balances, programs } from "../src/lib/portfolio";
import { egressPolicy } from "../src/db/egress";
let statements = 0;
let pg: PGlite, server: PGLiteSocketServer, db: ReturnType<typeof postgres>;
vi.mock("../src/worker/listed-equities.json", () => ({
  default: {
    asOf: new Date().toISOString().slice(0, 10),
    equities: { NVDA: ["NVIDIA Corporation - Common Stock", "NASDAQ"] },
  },
}));
vi.mock("../src/db/client", () => ({ sql: () => db }));
const mint = "So11111111111111111111111111111111111111112",
  owner = "11111111111111111111111111111111";
beforeEach(() => {
  vi.stubEnv(
    "COINGECKO_PERIOD_START",
    new Date(Date.now() - 86400000).toISOString().slice(0, 10) + "T00:00:00Z",
  );
  vi.stubEnv(
    "COINGECKO_PERIOD_END",
    new Date(Date.now() + 29 * 86400000).toISOString().slice(0, 10) +
      "T00:00:00Z",
  );
  vi.stubEnv("COINGECKO_PERIOD_OPENING_USED", "4");
});
const requests: string[] = [];
let pageCount = 0,
  price = "103";
const now = new Date().toISOString();
function ticker(venue: string) {
  return {
    market: { identifier: venue, name: venue },
    base: venue === "dex" ? mint : "TEST",
    target:
      venue === "dex" ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : "USDC",
    target_coin_id: "usd-coin",
    last: venue === "dex" ? price : 100,
    coin_id: "token",
    last_traded_at: now,
    last_fetch_at: now,
    converted_last: { usd: venue === "dex" ? price : 100 },
    converted_volume: { usd: 7000 },
    cost_to_move_up_usd: 100,
    cost_to_move_down_usd: 200,
    is_stale: false,
    is_anomaly: false,
    trade_url: "https://cex.example/trade/T",
  };
}
function adapter(url: URL | string | Request) {
  const u = new URL(String(url));
  requests.push(u.pathname);
  let obj: unknown;
  if (u.pathname.endsWith("/key"))
    obj = {
      plan: "Analyst",
      rate_limit_request_per_minute: 50,
      current_remaining_monthly_calls: 499995,
      monthly_call_credit: 500000,
    };
  else if (u.pathname.endsWith("/rwas/list"))
    obj = [
      { id: "nvidia", name: "NVIDIA", symbol: "NVDA", asset_type: "stock" },
    ];
  else if (u.pathname.endsWith("/rwas/markets"))
    obj = [
      {
        id: "nvidia",
        name: "NVIDIA",
        symbol: "NVDA",
        asset_type: "stock",
        tokenized_market_data: { current_price: 100 },
      },
    ];
  else if (u.pathname.endsWith("/rwas/nvidia"))
    obj = {
      id: "nvidia",
      asset_type: "stock",
      tokens: [
        {
          id: "token",
          symbol: "TEST",
          name: "Example xStock",
          issuer_details: { id: "xstocks-ecosystem", name: "Test issuer" },
          platforms: { solana: mint },
        },
      ],
    };
  else if (u.pathname.endsWith("/tickers")) {
    pageCount++;
    obj = {
      tickers:
        u.searchParams.get("page") === "1"
          ? Array.from({ length: 100 }, (_, i) => ticker(i % 2 ? "cex" : "dex"))
          : [],
    };
  } else if (u.pathname.includes("/solana/dexes"))
    obj = {
      links: { next: null },
      data: [{ id: "dex", attributes: { name: "dex" } }],
    };
  else if (u.pathname.endsWith("/exchanges/cex"))
    obj = { centralized: true, url: "https://cex.example" };
  else if (u.pathname.endsWith("/market_chart"))
    obj = { tokenized_prices: [[Date.now(), 100]] };
  else throw Error("Unexpected provider call");
  return Promise.resolve(Response.json(obj));
}
beforeAll(async () => {
  pg = await PGlite.create();
  server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  const url = "postgres://postgres@" + server.getServerConn() + "/postgres";
  db = postgres(url, {
    max: 1,
    prepare: false,
    onnotice: () => {},
    debug: () => statements++,
  });
  await migrate(drizzle(db), {
    migrationsFolder: "drizzle",
    migrationsSchema: "rwabit_migrations",
  });
  const verified = proof(
    "nvidia",
    {
      mint,
      id: "token",
      symbol: "TEST",
      issuer: "xstocks-ecosystem",
      issuerName: "Test issuer",
    },
    "dex",
    ticker("dex").target,
    now,
  );
  await db`insert into rwabit.control(id,data) values(${"dex-pool:" + verified.pool},${JSON.stringify(verified)}::text::jsonb)`;
}, 60000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await db?.end();
  await server?.stop();
  await pg?.close();
});
it("persists a full scan atomically, pages once and serves filters/history without provider traffic", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  vi.stubGlobal("fetch", adapter);
  const provider = new Provider(db, true);
  await cycle(db, provider);
  expect(pageCount).toBe(2);
  const count = requests.length;
  expect((await summary()).opportunities).toBe(1);
  expect(await venues()).toHaveLength(2);
  const page = await opportunities(new URLSearchParams("minSpread=1"));
  expect(page.total).toBe(1);
  expect(page.items[0].tier).toBe("HOT");
  const id = page.items[0].id;
  expect((await opportunities(new URLSearchParams("groups=DEX"))).total).toBe(
    0,
  );
  expect((await opportunities(new URLSearchParams("exclude=cex"))).total).toBe(
    0,
  );
  expect(
    (await opportunities(new URLSearchParams("minVolume=10000"))).total,
  ).toBe(0);
  expect((await catalogPage(new URLSearchParams())).total).toBe(1);
  expect((await asset("nvidia"))?.tokens[0].mint).toBe(mint);
  expect((await route(id))?.low.url).toBe("https://cex.example/trade/T");
  expect((await history(id, "1h"))?.points[0].spread).toBe(3);
  const [firstProof] =
    await db`select data from rwabit.control where id like 'dex-pool:%' limit 1`;
  await db`insert into rwabit.control(id,data) values(${"dex-pool:" + mint},${JSON.stringify({ ...firstProof.data, pool: mint })}::text::jsonb)`;
  expect((await summary()).opportunities).toBe(0);
  await db`delete from rwabit.control where id=${"dex-pool:" + mint}`;
  expect(requests.length).toBe(count);

  const [chartReview] =
    await db`select data from rwabit.control where id='chart-review:nvidia'`;

  expect(chartReview?.data).toBe("aggregate");

  const chartCalls = requests.filter((p) => p.endsWith("/market_chart")).length;

  expect(chartCalls).toBeGreaterThan(0);

  // A later packet carries a slightly older CEX trade. Do not replace the
  // newer trade or renew its original worker observation timestamp.
  const newer = new Date(Date.parse(now) + 1000).toISOString();
  const [original] =
    await db`update rwabit.market set data=jsonb_set(data,'{at}',to_jsonb(${newer}::text)) where venue='cex' returning data,observed`;
  price = "98";
  await db`update rwabit.asset set due=now()`;

  const info = vi.spyOn(console, "info");

  try {
    await cycle(db, provider);

    expect(
      info.mock.calls.some(([message]) => message === "Chart refresh deferred"),
    ).toBe(false);

    expect(requests.filter((p) => p.endsWith("/market_chart"))).toHaveLength(
      chartCalls,
    );
  } finally {
    info.mockRestore();
  }

  expect((await route(id))?.closed).toBeTruthy();
  expect(
    (await db`select data,observed from rwabit.market where venue='cex'`)[0],
  ).toEqual(original);
  expect(await db`select * from rwabit.sample`).toHaveLength(2);
});
it("keeps stock and inactive route watch rows with native history and uses only cached comparisons on reads", async () => {
  const [closed] =
    await db`select id from rwabit.route where closed is not null limit 1`;
  const saved = await watchlist(
    new URLSearchParams("kind=routes&ids=" + closed.id),
  );
  expect(saved.items[0]).toMatchObject({ status: "Inactive", asset: "nvidia" });
  expect(saved.items[0].trend).toHaveLength(30);
  const stocks = await watchlist(new URLSearchParams("kind=stocks&ids=nvidia"));
  expect(stocks.items[0].status).toBe("Current");
  expect(stocks.items[0].trend.some((v) => v !== null)).toBe(true);
  const leader = new Provider(db, true);
  const day = (n: number) => tradingDate(Date.now() + n * 86400000);
  const network = vi.fn(async (input: URL) => {
    if (input.pathname.endsWith("calendar"))
      return Response.json(
        [-1, 1, 2].map((n) => ({
          date: day(n),
          open: "09:30",
          close: "16:00",
        })),
      );
    if (input.pathname.endsWith("assets"))
      return Response.json([
        {
          id: "instrument",
          name: "NVIDIA Corporation Common Stock",
          class: "us_equity",
          status: "active",
          symbol: "NVDA",
          exchange: "NASDAQ",
        },
      ]);
    if (
      input.pathname.endsWith("snapshots") &&
      input.searchParams.get("symbols") === "NVDA" &&
      input.searchParams.get("feed") === "iex"
    )
      return Response.json({
        NVDA: { dailyBar: { t: day(-1) + "T12:00:00Z", c: 100 } },
      });
    throw Error("Unexpected request");
  });
  vi.stubGlobal("fetch", network);
  await stockStep(db, leader);
  expect(network).not.toHaveBeenCalled();
  vi.stubEnv("TRADFI_ENABLED", "true");
  vi.stubEnv("TRADFI_DISPLAY_APPROVED", "true");
  vi.stubEnv("TRADFI_REDISTRIBUTION_CONFIRMED", "true");
  vi.stubEnv("ALPACA_API_KEY", "test");
  vi.stubEnv("ALPACA_API_SECRET", "test");
  await stockStep(db, leader);
  await stockStep(db, new Provider(db, true));
  expect(network).toHaveBeenCalledTimes(3);
  const page = await stockPage(
    new URLSearchParams("q=nvda&direction=discount"),
  );
  expect(page.summary.session).toBe("Closed");
  expect(page.items[0]).toMatchObject({
    status: "Previous close",
    premium: "-2",
  });
  expect(page.items[0].trend).toContain(-2);
  const request = (suffix: string) => {
    const url = new URL("http://localhost/api/" + suffix);
    return GET(new NextRequest(url), {
      params: Promise.resolve({ path: url.pathname.slice(5).split("/") }),
    });
  };
  const response = await request(
    "opportunities?mode=tradfi&q=nvda&direction=discount",
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect((await response.json()).items[0]).toMatchObject({
    reference: { price: "100" },
    leg: { price: "98" },
    premium: "-2",
    status: "Previous close",
  });
  const path =
    "tradfi/nvidia/history?range=1h&market=" +
    encodeURIComponent(page.items[0].id);
  expect((await (await request(path)).json()).points.at(-1)).toMatchObject({
    spread: -2,
  });
  vi.stubEnv("TRADFI_REDISTRIBUTION_CONFIRMED", "false");
  expect((await request(path)).status).toBe(404);
  expect((await (await request("tradfi/nvidia")).json()).items).toEqual([]);
  vi.stubEnv("TRADFI_REDISTRIBUTION_CONFIRMED", "true");
  const history = await stockHistory(
    "nvidia",
    new URLSearchParams({ market: page.items[0].id, range: "7d" }),
  );
  expect(history?.points.at(-1)).toMatchObject({
    low: 100,
    high: 98,
    spread: -2,
    previousClose: true,
  });
  expect(
    (await stockPage(new URLSearchParams("groups=DEX&minSpread=1"))).total,
  ).toBe(0);
  expect(network).toHaveBeenCalledTimes(3);
  vi.stubEnv("TRADFI_DISPLAY_APPROVED", "false");
  expect((await stockPage(new URLSearchParams())).items).toEqual([]);
  expect(
    await stockHistory(
      "nvidia",
      new URLSearchParams({ market: page.items[0].id }),
    ),
  ).toBeNull();
});
it("commits paged IEX history in PostgreSQL, resumes without a refetch and never invents token samples", async () => {
  const { stockHistoryStep } = await import("../src/worker/stock-history");
  for (const key of [
    "TRADFI_ENABLED",
    "TRADFI_DISPLAY_APPROVED",
    "TRADFI_REDISTRIBUTION_CONFIRMED",
  ])
    vi.stubEnv(key, "true");
  vi.stubEnv("ALPACA_API_KEY", "fixture");
  vi.stubEnv("ALPACA_API_SECRET", "fixture");
  const start = Math.floor(Date.now() / 3600000) * 3600000 - 7200000;
  const sessions = [
    { date: tradingDate(start), open: start, close: start + 3600000 },
  ];
  await db`insert into rwabit.control(id,data) values('stock-history-calendar',${JSON.stringify({ checked: Date.now(), sessions })}::text::jsonb)`;
  const feed = vi.fn(async (input: URL) => {
    const next = input.searchParams.has("page_token");
    return Response.json({
      bars: {
        NVDA: [
          {
            t: new Date(start + (next ? 1800000 : 0)).toISOString(),
            c: next ? 104 : 102,
          },
        ],
      },
      next_page_token: next ? null : "next",
    });
  });
  vi.stubGlobal("fetch", feed);
  const step = async () => {
    await db`update rwabit.control set data='{}' where id='stock-history'`;
    await stockHistoryStep(db, new Provider(db, true));
  };
  await step();
  expect(
    await db`select id from rwabit.control where id like 'stock-history-job:%' and data->>'page'='next'`,
  ).toHaveLength(2);
  await step();
  await step();
  expect(feed).toHaveBeenCalledTimes(4);
  expect(
    await db`select id from rwabit.control where id like 'stock-history-job:%'`,
  ).toHaveLength(0);
  const detail = await stockPage(new URLSearchParams(), "nvidia");
  const history = await stockHistory(
    "nvidia",
    new URLSearchParams({ market: detail.items[0].id, range: "30d" }),
  );
  expect(history?.points.find((p) => p.time === start)).toMatchObject({
    low: 104,
    lowTime: start + 1800000,
    high: null,
    spread: null,
    stockBar: true,
  });
});
it("records regular session USD pairs, persists backoff and leaves CoinGecko accounting untouched", async () => {
  vi.stubEnv("TRADFI_ENABLED", "true");
  vi.stubEnv("TRADFI_DISPLAY_APPROVED", "true");
  vi.stubEnv("TRADFI_REDISTRIBUTION_CONFIRMED", "true");
  vi.stubEnv("ALPACA_API_KEY", "fixture");
  vi.stubEnv("ALPACA_API_SECRET", "fixture");
  const now = Date.now();
  const calendar = {
    checked: now,
    sessions: [-1, 0, 1].map((offset) => ({
      date: tradingDate(now + offset * 86400000),
      open: now + offset * 86400000 - 3600000,
      close: now + offset * 86400000 + 3600000,
    })),
  };
  const before = await db`select used,attempts from rwabit.quota`;
  await db`update rwabit.control set data=${JSON.stringify(calendar)}::text::jsonb where id='stock-calendar'`;
  const due = async () => {
    await db`update rwabit.control set data='{}' where id='stock-job'`;
    await db`update rwabit.control set at=now()-interval '10 minutes' where id in ('stock-ref:nvidia','stock-sampled')`;
  };
  await due();
  const feed = vi.fn(async () =>
    Response.json({
      NVDA: { latestTrade: { p: 102, t: new Date(now).toISOString() } },
    }),
  );
  vi.stubGlobal("fetch", feed);
  await stockStep(db, new Provider(db, true));
  expect(feed).toHaveBeenCalledTimes(1);
  const series =
    await db`select point from rwabit.control c cross join lateral jsonb_each(c.data) r(k,point) where c.id like 'stock-5m:%' and point->>0='102'`;
  expect(series.length).toBeGreaterThan(0);
  expect(series[0].point[4]).toBe(false);
  await due();
  feed.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { "retry-after": "600" } }),
  );
  await stockStep(db, new Provider(db, true));
  await stockStep(db, new Provider(db, true));
  expect(feed).toHaveBeenCalledTimes(2);
  const [state] =
    await db`select data from rwabit.control where id='stock-job'`;
  expect(state.data.failures).toBe(1);
  expect(state.data.next).toBeGreaterThanOrEqual(now + 600000);
  expect(state.data.reason).toBe("snapshots HTTP 429");
  expect(await db`select used,attempts from rwabit.quota`).toEqual(before);
});

it("enforces verified reads for legacy assets and links, quote selection and warnings independent of unknown volume", async () => {
  await db`insert into rwabit.asset(id,name,symbol,tokens,data) values('private-pre-ipo','Private','P','[{"mint":"legacy"}]','{}')`;
  expect(await asset("private-pre-ipo")).toBeNull();
  expect((await catalogPage(new URLSearchParams())).total).toBe(1);
  expect((await opportunities(new URLSearchParams("quote=tether"))).total).toBe(
    0,
  );
  const [r] =
    await db`select id,data from rwabit.route where closed is null limit 1`;
  await db`update rwabit.route set data=jsonb_set(jsonb_set(data,'{low,volume}','"1999"'),'{high,volume}','null') where id=${r.id}`;
  expect(
    (await opportunities(new URLSearchParams("quote=usd-coin"))).total,
  ).toBe(1);
  expect((await opportunities(new URLSearchParams("hideLow=true"))).total).toBe(
    0,
  );
  await db`update rwabit.route set data=${JSON.stringify(r.data)}::text::jsonb where id=${r.id}`;
});
it("keeps complete ranking inputs and active routes through structurally incomplete observations", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  vi.stubGlobal("fetch", (url: string) =>
    url.includes("/tickers")
      ? Promise.resolve(Response.json({ tickers: [{ invalid: true }] }))
      : adapter(url),
  );
  const [before] =
    await db`select tier,schedule from rwabit.asset where id='nvidia'`;
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  const [after] =
    await db`select partial,tier,schedule from rwabit.asset where id='nvidia'`;
  expect(after.partial).toBe(true);
  expect(after.tier).toBe(before.tier);
  expect(after.schedule).toMatchObject({
    ...before.schedule,
    retry: "partial",
  });
  const open = await opportunities(new URLSearchParams());
  expect(open.total).toBe(1);
  expect(open.items[0]).toMatchObject({ partial: true, closed: null });
  expect(await route(open.items[0].id)).toMatchObject({
    partial: true,
    closed: null,
  });
});
it("excludes a stored issuer facility from public venue, market and route reads", async () => {
  const [leg] = await db`select * from rwabit.market limit 1`;
  const data = {
    ...leg.data,
    id: "historical-issuer",
    venue: "ondo_global_markets",
    name: "Issuer facility",
  };
  await db`insert into rwabit.market(id,asset,mint,venue,data,observed) values(${data.id},${leg.asset},${leg.mint},${data.venue},${JSON.stringify(data)}::text::jsonb,now())`;
  expect((await venues()).map((v) => v.id)).not.toContain(data.venue);
  expect(
    (await asset(leg.asset))?.markets.map((l: { venue: string }) => l.venue),
  ).not.toContain(data.venue);
  const [prior] =
    await db`select * from rwabit.route where closed is null limit 1`;
  const historical = { ...prior.data, low: data };
  await db`insert into rwabit.route(id,asset,mode,lower,higher,since,seen,data,spread) values('historical-route',${leg.asset},'exchange',${data.id},${prior.higher},now(),now(),${JSON.stringify(historical)}::text::jsonb,1)`;
  expect(await route("historical-route")).toBeNull();
});
it("resumes more than ten unknown venues after restart without another ticker page or a false closure", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  const venues = Array.from(
    { length: 13 },
    (_, i) => "new-" + String(i).padStart(2, "0"),
  );
  let pages = 0;
  const lookedUp: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/tickers")) {
      pages++;
      return Response.json({
        tickers: [ticker("cex"), ticker("dex"), ...venues.map(ticker)],
      });
    }
    if (url.includes("/exchanges/new-")) {
      lookedUp.push(new URL(url).pathname);
      return Response.json({ centralized: !url.includes("new-12") });
    }
    return adapter(url);
  });
  const [original] =
    await db`select id from rwabit.route where closed is null limit 1`;
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect(lookedUp).toHaveLength(10);
  expect(
    (await db`select partial,schedule from rwabit.asset where id='nvidia'`)[0],
  ).toMatchObject({ partial: true, schedule: { retry: "venue" } });
  expect(
    (await db`select closed from rwabit.route where id=${original.id}`)[0]
      .closed,
  ).toBeNull();
  expect(
    (
      await db`select count(*)::int n from rwabit.market where venue like 'new-%'`
    )[0].n,
  ).toBe(10);
  const [staged] =
    await db`select data from rwabit.control where id='venue-stage:nvidia'`;
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect(pages).toBe(1);
  expect(new Set(lookedUp).size).toBe(13);
  expect(lookedUp).toHaveLength(13);
  expect(
    await db`select id from rwabit.market where venue='new-12'`,
  ).toHaveLength(0);
  expect(
    await db`select id from rwabit.control where id='venue-stage:nvidia'`,
  ).toHaveLength(0);
  expect(
    new Date(
      (await db`select observed from rwabit.market where venue='new-11'`)[0]
        .observed,
    ).toISOString(),
  ).toBe(staged.data.observed);
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect(pages).toBe(2);
  expect(lookedUp).toHaveLength(13);
});
it("requires fresh evidence from both legs to close, and keeps sub-threshold pairs in the recurring queue", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  const [r] =
    await db`select id,data from rwabit.route where closed is null and data->'low'->>'venue'='dex' and data->'high'->>'venue'='cex'`;
  expect(r).toBeTruthy();
  for (const field of ["at", "observed"]) {
    await db`update rwabit.route set data=jsonb_set(data,${db.array(["high", field])}::text[],to_jsonb('2001-01-01T00:00:00.000Z'::text)) where id=${r.id}`;
    expect(
      (await opportunities(new URLSearchParams({ ids: r.id }))).total,
    ).toBe(0);
    expect(
      (await opportunities(new URLSearchParams({ ids: r.id, status: "stale" })))
        .total,
    ).toBe(1);
    await db`update rwabit.route set data=${JSON.stringify(r.data)}::text::jsonb where id=${r.id}`;
  }
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("/tickers")
      ? Response.json({
          tickers: [
            ticker("cex"),
            { ...ticker("dex"), last_traded_at: "2001-01-01T00:00:00Z" },
          ],
        })
      : adapter(url),
  );
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect((await route(r.id))?.closed).toBeNull();
  expect(
    (await db`select schedule from rwabit.asset where id='nvidia'`)[0].schedule,
  ).toMatchObject({ routes: 0, spread: null, awaitingFreshPair: true });
  price = "99.95";
  vi.stubGlobal("fetch", adapter);
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect((await route(r.id))?.closed).toBeTruthy();
  expect(
    (await db`select data from rwabit.route where id=${r.id}`)[0].data
      .closeReason,
  ).toBe("below_threshold");
  expect(
    (await db`select schedule from rwabit.asset where id='nvidia'`)[0].schedule
      .routes,
  ).toBe(1);
  const prior = pageCount;
  await db`update rwabit.asset set due=now() where id='nvidia'`;
  await cycle(db, new Provider(db));
  expect(pageCount).toBeGreaterThan(prior);
});
it("does not fetch after a persisted quota cutoff or a spent discovery budget", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  const send = vi.fn(adapter);
  vi.stubGlobal("fetch", send);
  const p = new Provider(db, true);
  await db`update rwabit.quota set used=ceiling`;
  await expect(p.get("/rwas/markets")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await db`update rwabit.quota set used=2`;
  await db`update rwabit.control set data='40' where id='initial-discovery'`;
  await expect(p.get("/rwas/markets")).rejects.toThrow("discovery");
  expect(send).not.toHaveBeenCalled();
});
it("parses both token programs, aggregates precise holdings and rejects invalid addresses", async () => {
  const send = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const program = JSON.parse(String(init?.body)).params[1].programId;
    return Response.json({
      result: {
        value: [
          {
            account: {
              owner: program,
              data: {
                parsed: {
                  type: "account",
                  info: {
                    owner,
                    mint,
                    tokenAmount: {
                      amount: "10000000000000000001",
                      decimals: 9,
                    },
                  },
                },
              },
            },
          },
        ],
      },
    });
  });
  expect((await balances(owner, send)).get(mint)?.toString()).toBe(
    "20000000000.000000002",
  );
  expect(send).toHaveBeenCalledTimes(programs.length);
  await expect(balances("invalid", send)).rejects.toThrow();
  vi.stubGlobal("fetch", send);
  const { GET } = await import("../src/app/api/[...path]/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(
    new NextRequest("http://localhost/api/portfolio?address=" + owner),
    { params: Promise.resolve({ path: ["portfolio"] }) },
  );
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.status).toBe(200);
  const { items } = await res.json();
  expect(items[0]).toMatchObject({
    assetName: "NVIDIA",
    assetSymbol: "NVDA",
    asset: "nvidia",
    token: { mint },
    quantity: "20000000000.000000002",
  });
  expect(items[0]).toHaveProperty("assetImage");
  expect(send).toHaveBeenCalledTimes(programs.length * 2);
});
it("reduces DB traffic when projected monthly egress reaches 4 GB", () => {
  expect(egressPolicy(1e9, 10, 30).status).toBe("warning");
  expect(egressPolicy(2e9, 10, 30).ttl).toBeGreaterThan(20000);
});

it("serializes competing reservations at the soft cutoff", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  const send = vi.fn(adapter);
  vi.stubGlobal("fetch", send);
  await db`update rwabit.quota set used=449999,ceiling=500000,checked=now()`;
  const results = await Promise.allSettled([
    new Provider(db).get("/rwas/markets"),
    new Provider(db).get("/rwas/markets"),
  ]);
  expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});
it("keeps prior snapshots on a failed ticker page and persists provider backoff", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  await db`update rwabit.quota set used=5,ceiling=500000,checked=now()`;
  await db`update rwabit.asset set due=now()`;
  const [before] = await db`select scanned from rwabit.asset where id='nvidia'`;
  const send = vi.fn((url: string) =>
    url.includes("/tickers") && url.includes("page=2")
      ? Promise.resolve(
          new Response(null, {
            status: 429,
            headers: { "Retry-After": "120" },
          }),
        )
      : adapter(url),
  );
  vi.stubGlobal("fetch", send);
  await expect(cycle(db, new Provider(db))).rejects.toThrow("429");
  const [after] = await db`select scanned from rwabit.asset where id='nvidia'`;
  expect(after.scanned).toEqual(before.scanned);
  const n = send.mock.calls.length;
  await expect(new Provider(db).get("/rwas/markets")).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(n);
});

it("persists tier transitions, retains schedule on provider failure, and deduplicates activity on restart", async () => {
  const { rebalance } = await import("../src/worker/ranking");
  await db`update rwabit.route set closed=now() where asset='nvidia' and closed is null`;
  await db`update rwabit.asset set schedule=schedule||'{"spread":null,"markets":1,"routes":0}'::jsonb where id='nvidia'`;
  await rebalance(db, true);
  expect(
    (await db`select tier from rwabit.asset where id='nvidia'`)[0].tier,
  ).toBe(3);
  const first = await db`select data from rwabit.tier_activity order by id`;
  expect(first.at(-1)?.data.to).toBe("ULTRA COLD");
  await rebalance(db, true);
  expect(await db`select id from rwabit.tier_activity`).toHaveLength(
    first.length,
  );
  await db`update rwabit.asset set schedule=schedule||'{"markets":0}'::jsonb where id='nvidia'`;
  await rebalance(db, true);
  expect(
    (await db`select tier,schedule from rwabit.asset where id='nvidia'`)[0]
      .schedule.interval,
  ).toBe(1209600);
});

it("reserves recurring and discovery starts under sustained backlog and counts completed first inspections once", async () => {
  const { claimDue, discovery, announceDiscovery } =
    await import("../src/worker/queue");
  const { workerStatus } = await import("../src/worker/status");
  const { rebalance } = await import("../src/worker/ranking");
  await db`update rwabit.asset set due=now()+interval '1 day' where id='nvidia'`;
  await db`update rwabit.asset set tier=0,due=now()-interval '2 minutes',schedule=schedule||'{"assigned":true,"routes":1,"markets":2,"spread":3,"validUntil":1}'::jsonb where id='nvidia'`;
  await rebalance(db, true);
  expect(
    (
      await db`select tier,due<now() overdue from rwabit.asset where id='nvidia'`
    )[0],
  ).toMatchObject({ tier: 2, overdue: true });
  await db`delete from rwabit.control where id in ('queue-service','initial-market-discovery-completed')`;
  for (const [group, tier, n] of [
    ["priority", 1, 10],
    ["discovery", 4, 5],
    ["background", 2, 1],
    ["ultra", 3, 1],
    ["dormant", 4, 1],
  ] as const) {
    const schedule =
      group === "discovery"
        ? {}
        : { markets: 1, assigned: true, firstInspected: now };
    await db`insert into rwabit.asset(id,name,symbol,tier,schedule,data,due) select ${group}::text||i,'Test','TEST',${tier},${JSON.stringify(schedule)}::text::jsonb,jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),now()-${group === "discovery" ? 24 : 1}*interval '1 hour' from generate_series(1,${n}::int)i`;
  }
  const first = await discovery(db);
  expect(first.pending).toBe(5);
  await announceDiscovery(db);
  expect(
    await db`select id from rwabit.control where id='initial-market-discovery-completed'`,
  ).toHaveLength(0);
  const { recoveryAssets } = await import("../src/worker/queue");
  await db`update rwabit.asset set scanned=now()-interval '1 hour' where id='nvidia'`;
  const cohort = await recoveryAssets(db);
  expect(cohort).toContain("nvidia");
  const turns = await Promise.all(
    Array.from({ length: 4 }, () => claimDue(db, cohort)),
  );
  expect(new Set(turns.map((r) => r!.id)).size).toBe(4);
  expect(turns.find((r) => r?.id === "nvidia")?.recovery).toBeTruthy();
  expect(cohort).not.toContain("nvidia");
  for (let i = 0; i < 4; i++) turns.push(await claimDue(db));
  const lanes = turns.map((r) => r!.lane);
  expect(new Set(lanes)).toEqual(
    new Set(["priority", "discovery", "background", "recurring"]),
  );
  expect(lanes.filter((l) => l === "priority").length).toBeGreaterThan(
    lanes.length / 2,
  );
  const selected = new Set(turns.map((r) => r!.id));
  for (let i = 0; i < 11; i++) {
    const r = await claimDue(db);
    if (r) selected.add(r.id);
  }
  for (const id of ["background1", "ultra1", "dormant1", "nvidia"])
    expect(selected.has(id)).toBe(true);
  expect(await claimDue(db)).toBeUndefined();
  // Even after the old two-minute hold expires, an active claim cannot be stolen.
  await db`update rwabit.asset set due=now()-interval '10 minutes' where id='nvidia'`;
  expect(await claimDue(db)).toBeUndefined();
  const { restoreClaims } = await import("../src/worker/queue");
  expect(await restoreClaims(db)).toBe(selected.size);
  expect(await restoreClaims(db)).toBe(0);
  await db`update rwabit.asset set due=now()+interval '1 day'`;
  await db`update rwabit.asset set schedule='{"firstInspected":"fixture"}' where id like 'discovery%'`;
  await announceDiscovery(db);
  await announceDiscovery(db);
  expect(
    await db`select id from rwabit.control where id='initial-market-discovery-completed'`,
  ).toHaveLength(1);
  expect((await workerStatus(db)).initialDiscovery.percent).toBe(100);
});

it("resumes pool pagination across restarts, exposes verified partial evidence and refreshes due pools together", async () => {
  const { dexMaintenance, assetProofs } = await import("../src/worker/dex");
  const provider = new Provider(db),
    pages: string[] = [];
  const base = {
    ...rawPool(mint, "dex"),
    attributes: { ...rawPool(mint, "dex").attributes, address: owner },
  };
  let batch = false;
  vi.spyOn(provider, "get").mockImplementation(async (path) => {
    pages.push(path);
    if (path.includes("/multi/")) return { data: batch ? [base] : [] };
    if (path.endsWith("page=1"))
      return { data: Array.from({ length: 20 }, () => base) };
    return { data: [rawPool(mint, "second-dex", ticker("dex").target, mint)] };
  });
  await db`insert into rwabit.control(id,data) values('dex-category-v1',jsonb_build_object('next',${Date.now() + 86400000}::bigint)) on conflict(id) do update set data=excluded.data`;
  const job = "dex-job:nvidia:token:xstocks-ecosystem:" + mint;
  await db`insert into rwabit.control(id,data) values(${job},'{"page":1,"retry":true,"next":0}'::jsonb)
      on conflict(id) do update set data=excluded.data,at=now()`;
  await dexMaintenance(db, provider);
  const [pending] =
    await db`select data from rwabit.control where id like 'dex-job:%'`;
  expect(pending.data).toMatchObject({ complete: false, page: 2 });
  expect(
    (await assetProofs(db, "nvidia")).some((proof) => proof.pool === owner),
  ).toBe(true);
  await dexMaintenance(db, provider);
  expect((await assetProofs(db, "nvidia")).length).toBe(2);
  expect(await dexMaintenance(db, provider)).toBe(false);
  expect(pages).toHaveLength(2);
  await db`update rwabit.control set data=jsonb_set(data,'{stateDue}','0') where id like 'dex-pool:%'`;
  batch = true;
  await dexMaintenance(db, provider);
  expect(pages[2].split("/multi/")[1].split("?")[0].split(",").sort()).toEqual(
    [owner, mint].sort(),
  );
  expect(await assetProofs(db, "nvidia")).toHaveLength(1);
});
it("uses an evidence-backed coin fallback only for missing DEX coverage and reuses its observation time", async () => {
  const provider = new Provider(db);
  let coinPages = 0;
  vi.spyOn(provider, "get").mockImplementation(async (path) => {
    if (path.startsWith("/coins/")) {
      coinPages++;
      return { tickers: [ticker("dex")] };
    }
    if (path.startsWith("/rwas/nvidia/tickers"))
      return { tickers: [ticker("cex")] };
    return (await adapter("https://fixture.invalid" + path)).json();
  });
  await db`update rwabit.asset set due=now()+interval '1 day'`;
  await db`update rwabit.asset set due=now()-interval '1 second' where id='nvidia'`;
  await db`delete from rwabit.control where id='backoff'`;
  await cycle(db, provider);
  const [first] =
    await db`select observed,data from rwabit.market where venue='dex'`;
  await db`update rwabit.asset set due=now()-interval '1 second' where id='nvidia'`;
  await cycle(db, provider);
  const [again] =
    await db`select observed,data from rwabit.market where venue='dex'`;
  expect(coinPages).toBe(1);
  expect(again.observed).toEqual(first.observed);
  expect(again.data.nativePrice).toBe(price);
});
it("shares exchanges across overlapping market sets and reuses persisted packets", async () => {
  const { sharedCex, batchKey } = await import("../src/worker/cex-batch");
  const venuesByStock = [
    ["a", "b"],
    ["a"],
    ["a", "b"],
    ["b"],
    ["a", "c"],
    ["c"],
  ];
  const ids = venuesByStock.map((_, i) => "batch-" + i);
  const { getAddressDecoder } = await import("@solana/addresses");
  for (const [i, id] of ids.entries()) {
    const tokens = [
      {
        id,
        mint: getAddressDecoder().decode(new Uint8Array(32).fill(i + 3)),
        issuer: "xstocks-ecosystem",
        symbol: "TEST",
      },
    ];
    const venues = venuesByStock[i];
    const schedule = {
      fullAt: Date.now(),
      fingerprint: id,
      batchCoverage: {
        coins: [id],
        venues,
        keys: venues.map((v) => batchKey(id, v, "usd-coin")),
      },
    };
    await db`insert into rwabit.asset(id,name,symbol,tokens,verified,partial,due,mapped,data,schedule)
      values(${id},${id},'TEST',${JSON.stringify(tokens)}::text::jsonb,true,false,now(),now(),
      jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),${JSON.stringify(schedule)}::text::jsonb)`;
  }
  const provider = new Provider(db);
  const get = vi.spyOn(provider, "get").mockImplementation(async (path) => {
    const u = new URL("https://fixture.invalid" + path);
    const venue = u.pathname.split("/")[2];
    if (u.pathname.startsWith("/rwas/"))
      return {
        tickers: venuesByStock[ids.indexOf(venue)].map((v) => ({
          ...ticker(v),
          coin_id: venue,
        })),
      };
    return {
      tickers: u.searchParams
        .get("coin_ids")!
        .split(",")
        .map((coin) => ({ ...ticker(venue), coin_id: coin })),
    };
  });
  const baseline = [];
  const serialStart = performance.now(),
    serialStatementStart = statements;
  for (const id of ids) {
    const [a] = await db`select id from rwabit.asset where id=${id}`;
    const result = (await provider.get(
      "/rwas/" + a.id + "/tickers?page=1",
    )) as { tickers: ReturnType<typeof ticker>[] };
    baseline.push(...result.tickers);
  }
  const serialMs = performance.now() - serialStart,
    serialStatements = statements - serialStatementStart;
  expect(get).toHaveBeenCalledTimes(6);
  get.mockClear();
  const pairs = [];
  const started = performance.now(),
    batchStatementStart = statements;
  for (const [i, id] of ids.entries()) {
    const [row] = await db`select * from rwabit.asset where id=${id}`;
    const packet = await sharedCex(db, provider, row, id);
    expect(packet?.partial).toBe(false);
    expect(packet?.rows.map((t) => t.market.identifier).sort()).toEqual(
      venuesByStock[i],
    );
    pairs.push(...packet!.rows);
  }
  const batchStatements = statements - batchStatementStart;
  const [metrics] =
    await db`select data from rwabit.control where id='cex-last-batch'`;
  expect(get).toHaveBeenCalledTimes(3);
  expect(metrics.data).toMatchObject({
    requests: 3,
    satisfied: 6,
    estimatedAvoided: 3,
    cexExpected: 9,
    cexReturned: 9,
  });
  const key = (t: Pick<ReturnType<typeof ticker>, "market" | "coin_id">) =>
    JSON.stringify([t.market.identifier, t.coin_id]);
  expect(pairs.map(key).sort()).toEqual(baseline.map(key).sort());
  console.info("Equivalent exchange fixture", {
    individualRequests: ids.length,
    exchangeRequests: 3,
    observations: pairs.length,
    serialMs: Math.round(serialMs),
    serialStatements,
    batchStatements,
    batchPersistenceMs: Math.round(performance.now() - started),
  });
  await db`delete from rwabit.control where id like 'cex-batch:%'`;
  get.mockClear();
  const anchors =
    await db`select * from rwabit.asset where id=any(${db.array(ids)}::text[])`;
  const concurrent = await Promise.all(
    anchors.map((r) => sharedCex(db, provider, r, r.id)),
  );
  expect(
    concurrent
      .flatMap((p) => p?.rows ?? [])
      .map(key)
      .sort(),
  ).toEqual(baseline.map(key).sort());
  expect(get).toHaveBeenCalledTimes(3);
  await db`delete from rwabit.control where id like 'cex-batch:%'`;
  get.mockClear();
  get.mockImplementation(async (path) => {
    const u = new URL("https://fixture.invalid" + path);
    const venue = u.pathname.split("/")[2];
    if (venue === "b") throw Error("Provider HTTP 502");
    return {
      tickers: u.searchParams
        .get("coin_ids")!
        .split(",")
        .map((coin) => ({ ...ticker(venue), coin_id: coin })),
    };
  });
  const [anchor] = await db`select * from rwabit.asset where id=${ids[0]}`;
  const partial = await sharedCex(db, provider, anchor, ids[0]);
  expect(partial).toMatchObject({ partial: true });
  expect(partial?.rows.map((r) => r.market.identifier)).toEqual(["a"]);
  const [other] = await db`select * from rwabit.asset where id=${ids[1]}`;
  expect(await sharedCex(db, new Provider(db), other, ids[1])).toMatchObject({
    partial: false,
    pages: 0,
  });
  await db`delete from rwabit.asset where id=any(${db.array(ids)}::text[])`;
});
it("assigns five HOT and fifteen WARM routes globally, deduplicates a stock, and preserves the earlier refresh deadline", async () => {
  const { rebalance } = await import("../src/worker/ranking");
  const [template] =
    await db`select * from rwabit.route where asset='nvidia' and mode='exchange' and data->'high'->>'venue'='cex' and data->'low'->>'venue'='dex' limit 1`;
  const at = new Date().toISOString(),
    seed = template.data;
  for (let i = 0; i < 23; i++) {
    const high = {
      ...seed.high,
      id: "rank-market-" + i,
      venue: "rank-venue-" + i,
      family: "rank-family-" + i,
      at,
      observed: at,
    };
    const low = { ...seed.low, at, observed: at };
    const r = { ...seed, id: "rank-" + i, low, high, spread: String(20 + i) };
    await db`insert into rwabit.market(id,asset,mint,venue,data,observed) values(${high.id},'nvidia',${mint},${high.venue},${JSON.stringify(high)}::text::jsonb,now())`;
    await db`insert into rwabit.route(id,asset,mode,lower,higher,since,seen,data,spread) values(${r.id},'nvidia','exchange',${low.id},${high.id},now(),now(),${JSON.stringify(r)}::text::jsonb,${r.spread})`;
  }
  const [before] =
    await db`update rwabit.asset set tier=1,schedule=schedule||'{"routes":23,"markets":24,"assigned":true}',due=now()+interval '20 seconds' where id='nvidia' returning due`;
  await rebalance(db, true);
  for (const [priority, count] of [
    ["HOT", 5],
    ["WARM", 15],
  ] as const)
    expect((await opportunities(new URLSearchParams({ priority }))).total).toBe(
      count,
    );
  const [after] = await db`select due,tier from rwabit.asset where id='nvidia'`;
  expect(after).toMatchObject({ tier: 0, due: before.due });
  const [prior] =
    await db`select data from rwabit.control where id='route-priorities'`;
  await opportunities(
    new URLSearchParams("page=4&sort=spread&dir=asc&q=hidden"),
  );
  expect(
    (await db`select data from rwabit.control where id='route-priorities'`)[0]
      .data,
  ).toEqual(prior.data);
});

it("keeps the last good listing directory on a failed refresh and atomically installs a valid version", async () => {
  const { refreshDirectory, parseDirectory } =
      await import("../src/worker/directory"),
    { activateDirectory, activeDirectory } =
      await import("../src/worker/eligibility");
  const start = Date.now(),
    when = start + 3600001,
    day = new Date(when).toISOString().slice(0, 10),
    stamp = day.slice(5, 7) + day.slice(8) + day.slice(0, 4);
  const original = activeDirectory();
  activateDirectory({
    ...original,
    asOf: new Date(start - 8 * 86400000).toISOString().slice(0, 10),
  });
  const failure = vi.fn(
    async () => new Response("Unavailable", { status: 503 }),
  );
  await refreshDirectory(db, failure, start);
  expect(
    (await db`select data from rwabit.control where id='listing-refresh'`)[0]
      .data.ok,
  ).toBe(false);
  await refreshDirectory(db, failure, start + 100);
  expect(failure).toHaveBeenCalledTimes(1);
  function source(other: boolean) {
    const rows = Array.from({ length: 501 }, (_, i) =>
      [
        (other ? "B" : "A") + i,
        "Example " + i + " Common Stock",
        "N",
        "N",
        other ? "N" : "N",
      ].join("|"),
    );
    if (!other) rows.push("NVDA|NVIDIA Corporation - Common Stock|N|N|N");
    return [
      [
        other ? "ACT Symbol" : "Symbol",
        "Security Name",
        "ETF",
        "Test Issue",
        other ? "Exchange" : "Financial Status",
      ].join("|"),
      ...rows,
      "File Creation Time: " + stamp + "12:00||||",
    ].join("\n");
  }
  expect(() =>
    parseDirectory(
      source(true).replace("File Creation Time:", "bad"),
      true,
      when,
    ),
  ).toThrow();
  await refreshDirectory(
    db,
    async (url) => new Response(source(String(url).includes("otherlisted"))),
    when,
  );
  expect(
    (await db`select data from rwabit.control where id='listing-directory'`)[0]
      .data.asOf,
  ).toBe(day);
  expect(
    (
      await db`select data->'listing' evidence from rwabit.asset where id='nvidia'`
    )[0].evidence.asOf,
  ).toBe(day);
  activateDirectory(original);
});

it("restores an interrupted claim only once after the leader restarts", async () => {
  const { restoreClaims } = await import("../src/worker/queue");
  const original = new Date(Date.now() - 20000).toISOString();
  await db`update rwabit.asset set due=now()+interval '2 minutes',schedule=schedule||jsonb_build_object('claimedDue',${original}::text) where id='nvidia'`;
  await restoreClaims(db);
  await restoreClaims(db);
  const [r] = await db`select due,schedule from rwabit.asset where id='nvidia'`;
  expect(new Date(r.due).toISOString()).toBe(original);
  expect(r.schedule.claimedDue).toBeUndefined();
});
it("reconciles an existing period without a new opening baseline and charges rolling attempts for unbilled errors", async () => {
  vi.stubEnv("COINGECKO_PRO_API_KEY", "fixture");
  vi.stubEnv("COINGECKO_PERIOD_OPENING_USED", "");
  await db`update rwabit.quota set used=100,checked=now()-interval '5 minutes'`;
  const send = vi.fn(async () =>
    Response.json({
      monthly_call_credit: 500000,
      current_remaining_monthly_calls: 499870,
      current_total_monthly_calls: 130,
      rate_limit_request_per_minute: 500,
    }),
  );
  vi.stubGlobal("fetch", send);
  const p = new Provider(db);
  await p.get("/key");
  const [before] =
    await db`select used,attempts,rate from rwabit.quota limit 1`;
  expect(before).toMatchObject({ used: 130, rate: 500 });
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response("", { status: 429, headers: { "Retry-After": "125" } }),
  );
  await expect(p.get("/rwas/test/tickers?page=1")).rejects.toThrow("429");
  const [after] = await db`select used,attempts from rwabit.quota limit 1`;
  expect(after.used).toBe(130);
  expect(after.attempts).toBe(before.attempts + 1);
  await expect(
    new Provider(db).get("/rwas/test/tickers?page=1"),
  ).rejects.toThrow("cooling down");
});

it("decodes chart review scalars, arrays and objects exactly once from PostgreSQL", async () => {
  const { cached } = await import("../src/worker/control-cache");
  for (const [index, value] of [
    "aggregate",
    "local",
    "[]",
    [[1796810000000, 100]],
    { prices: [] },
  ].entries()) {
    const key = "chart-cache-regression:" + index;
    const read = vi.fn(async () => value);
    expect(await cached(db, key, 21600000, read)).toEqual(value);
    expect(await cached(db, key, 21600000, read)).toEqual(value);
    expect(read).toHaveBeenCalledOnce();
  }
});

it("seeds both mints in one request before deep discovery and resumes beyond page ten", async () => {
  const { dexMaintenance } = await import("../src/worker/dex");
  const { getAddressDecoder } = await import("@solana/addresses");
  const address = (n: number) =>
    getAddressDecoder().decode(new Uint8Array(32).fill(n));
  const ids = ["layered-one", "layered-two"];
  const mints = [address(11), address(12)];
  // Isolate this discovery workload and restore the seeded jobs afterwards.
  await db`update rwabit.control set data=data|| '{"stateDue":9007199254740991}'::jsonb where id like 'dex-pool:%'`;
  for (const [i, id] of ids.entries()) {
    const token = {
      id,
      mint: mints[i],
      issuer: "xstocks-ecosystem",
      symbol: "T",
    };
    await db`insert into rwabit.asset(id,name,symbol,tokens,verified,due,data) values
      (${id},${id},'T',${JSON.stringify([token])}::text::jsonb,true,now()+interval '1 day',
       jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')))`;
  }
  await db`update rwabit.control set data=data||'{"next":9007199254740991}'::jsonb where id like 'dex-job:%' and id not like 'dex-job:layered-%'`;
  await db`insert into rwabit.control(id,data) values('pool-batch-entitlement','{"limit":50}'::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
  await db`update rwabit.control set data='{"next":0}'::jsonb where id='dex-category-v1'`;
  const provider = new Provider(db);
  const get = vi.spyOn(provider, "get").mockImplementation(async (path) => {
    if (path.includes("categories/"))
      return { data: [rawPool(mints[1], "dex", undefined, address(22))] };
    if (path.includes("tokens/multi/"))
      return {
        data: [
          {
            id: "solana_" + mints[0],
            type: "token",
            attributes: { address: mints[0], coingecko_coin_id: ids[0] },
            relationships: {
              top_pools: {
                data: [{ id: "solana_" + address(21), type: "pool" }],
              },
            },
          },
        ],
        included: [rawPool(mints[0], "dex", undefined, address(21))],
      };
    if (path.includes("page=10"))
      return {
        data: Array.from({ length: 20 }, (_, i) =>
          rawPool(mints[0], "dex", undefined, address(i + 40)),
        ),
      };
    if (path.includes("page=11"))
      return { data: [rawPool(mints[0], "dex", undefined, address(61))] };
    throw Error("Unexpected fixture endpoint");
  });
  expect(await dexMaintenance(db, provider)).toMatchObject({
    operation: "tokens",
    requested: 2,
    returned: 1,
    completed: 0,
    partial: 1,
  });
  const [job] =
    await db`select id,data from rwabit.control where id like 'dex-job:layered-one:%'`;
  expect(job.data).toMatchObject({
    seeded: true,
    complete: false,
    discoveryDeferred: true,
  });
  expect(
    await db`select id from rwabit.control where id=${"dex-pool:" + address(21)}`,
  ).toHaveLength(1);
  // Mature ranked evidence does not force the individual path.
  expect(await dexMaintenance(db, provider)).toBe(false);
  expect(get).toHaveBeenCalledTimes(1);
  await db`update rwabit.control set at=now(),data='{"page":28,"accepted":0,"next":0}'::jsonb where id='dex-category-v1'`;
  await db`update rwabit.control set data=data||'{"next":0}'::jsonb where id=${job.id}`;
  expect(await dexMaintenance(db, provider)).toBe(false);
  expect(get).toHaveBeenCalledTimes(1);
  await db`update rwabit.control set data=data||'{"page":10,"next":0}'::jsonb where id=${job.id}`;
  expect(await dexMaintenance(db, provider)).toMatchObject({
    operation: "deep",
    completed: 0,
  });
  const [progress] =
    await db`select data from rwabit.control where id=${job.id}`;
  expect(progress.data).toMatchObject({ page: 11, complete: false });
  const restored = new Provider(db);
  vi.spyOn(restored, "get").mockImplementation(get.getMockImplementation()!);
  expect(await dexMaintenance(db, restored)).toMatchObject({
    operation: "deep",
    completed: 1,
  });
  const [complete] =
    await db`select data from rwabit.control where id=${job.id}`;
  expect(complete.data).toMatchObject({
    page: null,
    complete: true,
    found: 21,
  });
  await db`delete from rwabit.control where id like 'dex-job:layered-%' or (id like 'dex-pool:%' and data->>'asset' like 'layered-%')`;
  await db`delete from rwabit.asset where id=any(${db.array(ids)}::text[])`;
});

it("bounds the release probe through Provider and leaves market and discovery state untouched", async () => {
  const { verifyBatches, verificationLimit } =
    await import("../src/worker/verify-batches");
  const { billingPeriod } = await import("../src/worker/schedule");
  const { poolProof } = await import("../src/worker/dex");
  const { getAddressDecoder } = await import("@solana/addresses");
  const { stableMints } = await import("../src/worker/quotes");
  const address = (n: number) =>
    getAddressDecoder().decode(new Uint8Array(32).fill(n));
  const sample = Array.from({ length: 4 }, (_, i) => ({
    asset: "probe-stock-" + i,
    token: {
      id: "probe-token-" + i,
      mint: address(i + 100),
      issuer: "xstocks-ecosystem",
      issuerName: "xStocks",
      symbol: "TEST",
    },
    pool: address(i + 110),
  }));
  const captured = new Map<string, ReturnType<typeof rawPool>>();
  for (const { asset, token, pool } of sample) {
    const listing = { expires: new Date(Date.now() + 86400000).toISOString() };
    await db`insert into rwabit.asset(id,name,symbol,data,tokens,verified)
      values(${asset},${asset},'TEST',${JSON.stringify({ id: asset, listing })}::text::jsonb,
        ${JSON.stringify([token])}::text::jsonb,true)`;
    const leg = { kind: "CEX", quoteId: "usd-coin", coin: token.id };
    await db`insert into rwabit.market(id,asset,mint,venue,data,observed)
      values(${asset},${asset},${token.mint},'probe-exchange',${JSON.stringify(leg)}::text::jsonb,now())`;
    const raw = rawPool(
      token.mint,
      "probe-dex",
      stableMints["usd-coin"].mint,
      pool,
    );
    captured.set(pool, raw);
    const evidence = poolProof(raw, asset, token, "fixture", Date.now());
    await db`insert into rwabit.control(id,data) values(${"dex-pool:" + pool},${JSON.stringify(evidence)}::text::jsonb)`;
  }
  vi.stubEnv("COINGECKO_PRO_API_KEY", "test-only");
  const period = billingPeriod();
  await db`delete from rwabit.control where id in ('request-window','tier-plan','backoff','dex-batch-capability')`;
  await db`insert into rwabit.quota(period,period_end,used,ceiling,rate,checked) values
    (${period.key},${new Date(period.end).toISOString()}::timestamptz,500,500000,500,now())
    on conflict(period) do update set used=excluded.used,ceiling=excluded.ceiling,rate=excluded.rate,checked=excluded.checked`;
  await db`update rwabit.control set data=jsonb_set(data,'{verified}','0') where id like 'dex-pool:%' and data->>'asset' not like 'probe-stock-%'`;
  const before = () => db`select
    (select jsonb_agg(to_jsonb(a) order by id) from rwabit.asset a) assets,
    (select jsonb_agg(to_jsonb(m) order by id) from rwabit.market m) markets,
    (select jsonb_agg(to_jsonb(c) order by id) from rwabit.control c where id like 'dex-job:%' or id like 'dex-pool:%') discovery`;
  const saved = await before();
  const network = vi.fn(async (url: string) => {
    const u = new URL(url);
    const path = u.pathname;
    if (path.includes("/pools/multi/"))
      return Response.json({
        data: path
          .split("/")
          .at(-1)!
          .split(",")
          .map((id) => captured.get(id)),
      });
    if (path.includes("/tokens/multi/"))
      return Response.json({
        data: path
          .split("/")
          .at(-1)!
          .split(",")
          .map((mint) => ({
            id: "solana_" + mint,
            type: "token",
            attributes: {
              address: mint,
              coingecko_coin_id: sample.find((r) => r.token.mint === mint)
                ?.token.id,
            },
          })),
      });
    if (path.includes("/categories/"))
      return Response.json({ data: [...captured.values()] });
    const feed = (coin: string) => ({
      ...ticker("probe-exchange"),
      coin_id: coin,
      last_traded_at: new Date().toISOString(),
    });
    if (path.includes("/rwas/"))
      return Response.json({
        tickers: [feed(sample.find((r) => path.includes(r.asset))!.token.id)],
      });
    if (path.includes("/exchanges/"))
      return Response.json({
        tickers: u.searchParams.get("coin_ids")!.split(",").map(feed),
      });
    throw Error("Unexpected fixture call");
  });
  vi.stubGlobal("fetch", network);
  const quota = () =>
    db`select used from rwabit.quota where period=${period.key}`;
  const [opening] = await quota();
  const capped = await verifyBatches(db, new Provider(db, false, undefined, 2));
  expect(capped).toMatchObject({
    attempts: 2,
    stopped: "Bounded verification request limit",
  });
  expect(network).toHaveBeenCalledTimes(2);
  expect(
    await db`select id from rwabit.control where id='dex-batch-capability'`,
  ).toHaveLength(0);
  const report = await verifyBatches(
    db,
    new Provider(db, false, undefined, verificationLimit),
  );
  expect(report).toMatchObject({
    attempts: 8,
    cex: { equivalentCoverage: true, baselineAttempts: 4, batchAttempts: 1 },
    dex: { equivalentCoverage: true, mintsReturned: 4, poolsVerified: 4 },
  });
  expect(network).toHaveBeenCalledTimes(10);
  expect((await quota())[0].used).toBe(opening.used + 10);
  expect(await before()).toEqual(saved);
  const [capability] =
    await db`select data-'scope' data from rwabit.control where id='dex-batch-capability'`;
  expect(capability.data).toEqual({ tokens: 4, pools: 4, category: true });
});

it("targets fresh onchain trades only where a compatible peer exists and reuses the trade cache", async () => {
  const { refreshDexTrades } = await import("../src/worker/dex-market");
  const { legsOf } = await import("../src/worker/normalize");
  const { pairs } = await import("../src/lib/domain");
  const { stableMints } = await import("../src/worker/quotes");
  const token = {
    id: "token",
    mint,
    symbol: "TEST",
    issuer: "xstocks-ecosystem",
    issuerName: "xStocks",
  };
  let stamp = new Date().toISOString();
  const dexProof = {
    ...proof("nvidia", token, "dex", stableMints["usd-coin"].mint, stamp),
    trades15m: 1,
  };
  const cex = legsOf(
    [{ ...ticker("cex"), last_traded_at: stamp }],
    "nvidia",
    [token],
    { cex: { kind: "CEX" } },
    stamp,
    120,
  );
  const provider = new Provider(db);
  const fetch = vi.spyOn(provider, "get").mockImplementation(async () => {
    stamp = new Date().toISOString();
    return {
      data: [
        {
          id: "solana_trade_1",
          type: "trade",
          attributes: {
            pool_address: dexProof.pool,
            pool_dex: dexProof.dex,
            from_token_address: mint,
            to_token_address: dexProof.quote,
            from_token_amount: "1",
            to_token_amount: "104",
            price_from_in_usd: "104",
            price_to_in_usd: "1",
            is_anomalous: false,
            block_timestamp: stamp,
          },
        },
      ],
      meta: { next_cursor: null },
    };
  });
  expect(
    (
      await refreshDexTrades(
        db,
        provider,
        "nvidia",
        [token],
        [dexProof],
        [],
        120,
      )
    ).requests,
  ).toBe(0);
  expect(
    (
      await refreshDexTrades(
        db,
        provider,
        "nvidia",
        [token],
        [{ ...dexProof, trades15m: 0, volume: "50000" }],
        cex,
        120,
      )
    ).requests,
  ).toBe(0);
  expect(
    (
      await refreshDexTrades(
        db,
        provider,
        "nvidia",
        [token],
        [
          {
            ...dexProof,
            stateObserved: Date.now() - 20 * 60000,
            volume: "50000",
          },
        ],
        cex,
        120,
      )
    ).requests,
  ).toBe(0);
  const first = await refreshDexTrades(
    db,
    provider,
    "nvidia",
    [token],
    [dexProof],
    cex,
    120,
  );
  const second = await refreshDexTrades(
    db,
    new Provider(db),
    "nvidia",
    [token],
    [dexProof],
    cex,
    120,
  );
  expect(fetch).toHaveBeenCalledOnce();
  expect(second.requests).toBe(0);
  expect(second.legs).toEqual(first.legs);
  const assetRow = {
    id: "nvidia",
    name: "NVIDIA",
    symbol: "NVDA",
    image: null,
    price: null,
    volume: null,
    cap: null,
    change: null,
    source: null,
  };
  expect(pairs(assetRow, first.legs, false)[0]).toMatchObject({
    spread: "4",
    low: { kind: "CEX" },
    high: { kind: "DEX", at: stamp, source: "onchain-trade" },
  });
});

it("serves cross-issuer scans, details and retained prices without provider requests or scheduling writes", async () => {
  const { stock, tokens } = await import("./issuer-fixture");
  const { issuerPage, issuerDetail, issuerSeries, currentIssuerDetail } =
    await import("../src/db/cross-issuer");
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  // This suite uses only the in-memory PostgreSQL socket. Keep all fixture
  // identities unique across earlier tests and exercise real DEX proof reads.
  await db`update rwabit.asset set verified=false`;
  await db`insert into rwabit.asset(id,name,symbol,data,verified,tokens,partial,schedule,tier) values(${stock.id},${stock.name},${stock.symbol},${JSON.stringify({ listing: stock.listing })}::text::jsonb,true,${JSON.stringify(tokens)}::text::jsonb,false,'{"assigned":true}',1)`;
  const dexProof = proof(
    stock.id,
    tokens[0],
    "delta",
    ticker("dex").target,
    new Date().toISOString(),
  );
  await db`insert into rwabit.control(id,data) values('dex-pool:cross-fixture',${JSON.stringify(dexProof)}::text::jsonb)`;
  for (const m of stock.markets) {
    const l = m.kind === "DEX" ? { ...m, pool: dexProof.pool } : m;
    await db`insert into rwabit.market(id,asset,mint,venue,data,observed) values(${l.id},${stock.id},${l.mint},${l.venue},${JSON.stringify(l)}::text::jsonb,${l.observed})`;
    await db`insert into rwabit.sample(market,at,price) values(${l.id},${l.at},${l.nativePrice})`;
  }
  const start = Date.now();
  const expiring = new Date(start - 295000).toISOString();
  await db`update rwabit.market set observed=${expiring},data=jsonb_set(data,'{observed}',to_jsonb(${expiring}::text)) where id='market-1'`;
  const baseline =
    await db`select tier,schedule,due from rwabit.asset where id=${stock.id}`;
  const before = statements;
  const [first, filtered] = await Promise.all([
    issuerPage(new URLSearchParams()),
    issuerPage(new URLSearchParams("groups=DEX")),
  ]);
  expect(statements - before).toBe(1);
  const withHistory = await issuerPage(new URLSearchParams("history=1"));
  expect(withHistory.items[0].trend?.[0]).toBeCloseTo((100 * 3) / 102);
  expect(withHistory.items[0].sampledMs).toBeNull();
  await issuerPage(new URLSearchParams("history=1&minSpread=1"));
  expect(statements - before).toBe(2);
  expect(first.items[0]).toMatchObject({
    assetTier: "WARM",
    difference: "3",
    high: { kind: "DEX" },
  });
  expect(filtered.items[0]).toMatchObject({
    difference: "2",
    low: { venue: "alpha" },
    high: { venue: "alpha" },
  });
  const clock = vi.spyOn(Date, "now");
  try {
    const scoped = new URLSearchParams("asset=example");
    clock.mockReturnValue(start + 6000);
    expect((await issuerPage(scoped)).total).toBe(0);
    const renewed = new Date(start + 7000).toISOString();
    await db`update rwabit.market set observed=${renewed},data=jsonb_set(data,'{observed}',to_jsonb(${renewed}::text)) where id='market-1'`;
    clock.mockReturnValue(start + 15000);
    expect((await issuerPage(scoped)).items[0]).toMatchObject({
      asset: stock.id,
      issuerCount: 2,
      registeredIssuerCount: 3,
      marketCount: 3,
    });
    expect((await issuerPage(new URLSearchParams("asset=other"))).total).toBe(
      0,
    );
  } finally {
    clock.mockRestore();
  }
  const cached = (await issuerDetail(stock.id))!;
  expect(cached.tokens).toHaveLength(3);
  expect(cached.comparisons).toHaveLength(1);
  const expired = currentIssuerDetail(cached, start + 310000);
  expect(expired?.comparisons).toHaveLength(0);
  expect(expired?.markets.every((m) => m.status === "Stale")).toBe(true);
  expect(cached.markets.every((m) => m.status === "Current")).toBe(true);
  expect(
    (await issuerSeries(stock.id, "usd-coin", "1h"))?.points[0].discrepancy
      ?.high,
  ).toContain("Delta");
  expect((await issuerSeries(stock.id, "tether", "7d"))?.points).toHaveLength(
    0,
  );
  await db`delete from rwabit.control where id='dex-pool:cross-fixture'`;
  expect((await issuerDetail(stock.id))?.markets).toHaveLength(2);
  expect(
    (await issuerSeries(stock.id, "usd-coin", "7d"))?.points[0].discrepancy
      ?.spread,
  ).toBe("2");
  expect(
    await db`select tier,schedule,due from rwabit.asset where id=${stock.id}`,
  ).toEqual(baseline);
  expect(
    await db`select id from rwabit.route where asset=${stock.id}`,
  ).toHaveLength(0);
  // Two quote groups, only USDC has consecutive aligned closes. Duration
  // sorting puts missing history last even when the other spread is higher.
  for (const m of stock.markets.slice(0, 2)) {
    const next = {
      ...m,
      id: m.id + "-usdt",
      quote: "USDT",
      quoteId: "tether",
      nativePrice: m.id === "market-1" ? "110" : "100",
    };
    await db`insert into rwabit.market(id,asset,mint,venue,data,observed) values(${next.id},${stock.id},${next.mint},${next.venue},${JSON.stringify(next)}::text::jsonb,${next.observed})`;
    await db`insert into rwabit.sample(market,at,price) values(${m.id},${new Date(Date.parse(m.at) - 300000).toISOString()},${m.nativePrice})`;
  }
  const later = vi.spyOn(Date, "now").mockReturnValue(start + 35000);
  try {
    for (const dir of ["asc", "desc"]) {
      const sorted = await issuerPage(
        new URLSearchParams("sort=sampled&dir=" + dir),
      );
      expect(sorted.items.map((r) => [r.low.quote, r.sampledMs])).toEqual([
        ["USDC", 300000],
        ["USDT", null],
      ]);
    }
  } finally {
    later.mockRestore();
  }
  await db`update rwabit.asset set name='Example Class B' where id=${stock.id}`;
  expect(await issuerDetail(stock.id)).toBeNull();
  expect(network).not.toHaveBeenCalled();
});

it("counts the original UTC minute even when SQL commits after a minute boundary", async () => {
  const { workerStatus } = await import("../src/worker/status");
  const { rebalance } = await import("../src/worker/ranking");

  await db`delete from rwabit.control where id like 'worker-minute:%' or id='worker-runtime'`;
  await db`insert into rwabit.control(id,data) values('worker-runtime',
      jsonb_build_object('startedAt',now()-interval '6 minutes','stoppedAt',now()))`;
  await db`insert into rwabit.control(id,at,data)
      select 'worker-minute:'||to_char((now() at time zone 'UTC')-i*interval '1 minute','YYYY-MM-DD"T"HH24:MI'),
      now(),jsonb_build_object('busyMs',60000,'successful',n,'recurringCompleted',n)
      from (values (5,1),(4,3),(3,5),(2,7),(1,8),(0,7)) b(i,n)`;
  expect(
    (await workerStatus(db)).throughput.completeActiveMinutes,
  ).toMatchObject({
    minutes: 5,
    successful: 24,
    recurringPerMinute: 4.8,
  });
  await rebalance(db, true);
  const [row] = await db`select data from rwabit.control where id='tier-plan'`;
  expect(row.data.capacityEvidence).toMatchObject({
    minutes: 5,
    successes: 24,
  });
});

it("keeps the last free slot available for approaching HOT work but honors overdue lane service", async () => {
  const { claimDue } = await import("../src/worker/queue");
  await db`update rwabit.asset set due=now()+interval '2 hours',schedule=schedule-'claimedDue'`;
  await db`insert into rwabit.asset(id,name,symbol,tier,data,verified,tokens,schedule,due)
    select 'slot-'||i,'Slot','HOT'||i,0,jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),true,'[{"id":"fixture"}]'::jsonb,
    case when i=0 then '{"markets":2}'::jsonb else jsonb_build_object('claimedDue',now()) end, now()+interval '12 seconds' from generate_series(0,3) i`;
  await db`insert into rwabit.asset(id,name,symbol,tier,data,verified,schedule,due) values('slot-cold','Slot','SLOT',2,jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),true,'{"assigned":true,"markets":2}',now())`;
  await db`insert into rwabit.control(id,data) values('queue-service',jsonb_build_object('recurring',${Date.now()}::bigint)) on conflict(id) do update set data=excluded.data`;
  expect(await claimDue(db)).toBeUndefined();
  await db`update rwabit.control set data='{}' where id='queue-service'`;
  expect((await claimDue(db))?.id).toBe("slot-cold");
});

it("opens a calendar period only through a reserved quota probe and keeps the global rate window", async () => {
  for (const k of [
    "COINGECKO_PERIOD_START",
    "COINGECKO_PERIOD_END",
    "COINGECKO_PERIOD_OPENING_USED",
  ])
    vi.stubEnv(k, "");
  vi.stubEnv("COINGECKO_PRO_API_KEY", "fixture");
  const { billingPeriod } = await import("../src/worker/schedule");
  const period = billingPeriod();
  await db`delete from rwabit.quota`;
  await db`delete from rwabit.control where id in ('request-window','backoff')`;
  const send = vi.fn(async () =>
    Response.json({
      monthly_call_credit: 500000,
      current_remaining_monthly_calls: 490000,
      current_total_monthly_calls: 10000,
      rate_limit_request_per_minute: 3,
    }),
  );
  vi.stubGlobal("fetch", send);
  const p = new Provider(db);
  await expect(p.get("/coins/fixture")).rejects.toThrow("Quota unavailable");
  expect(send).not.toHaveBeenCalled();
  await p.get("/key");
  const [q] = await db`select * from rwabit.quota where period=${period.key}`;
  expect(q.used).toBe(10000);
  expect(q.attempts).toBe(1);
  expect(q.checked).toBeTruthy();
  await p.get("/coins/fixture");
  await expect(new Provider(db).get("/rwas/fixture")).rejects.toThrow(
    "Rate window full",
  );
  expect(send).toHaveBeenCalledTimes(2);
  const { workerStatus } = await import("../src/worker/status");
  const status = await workerStatus(db);
  expect(status.credits?.lastReportedRemaining).toBe(490000);
  expect(status.credits?.ceilingRemaining).toBe(439999);
});
