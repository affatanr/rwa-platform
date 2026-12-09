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
  db = postgres(url, { max: 1, prepare: false, onnotice: () => { } });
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

  const chartCalls = requests.filter(
    (p) => p.endsWith("/market_chart"),
  ).length;

  expect(chartCalls).toBeGreaterThan(0);

  price = "98";
  await db`update rwabit.asset set due=now()`;

  const info = vi.spyOn(console, "info");

  try {
    await cycle(db, provider);

    expect(
      info.mock.calls.some(
        ([message]) => message === "Chart refresh deferred",
      ),
    ).toBe(false);

    expect(
      requests.filter((p) => p.endsWith("/market_chart")),
    ).toHaveLength(chartCalls);
  } finally {
    info.mockRestore();
  }

  expect((await route(id))?.closed).toBeTruthy();
  expect(await db`select * from rwabit.sample`).toHaveLength(2);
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
  const turns = [];
  for (let i = 0; i < 8; i++) turns.push(await claimDue(db));
  const lanes = turns.map((r) => r.lane);
  expect(new Set(lanes)).toEqual(
    new Set(["priority", "discovery", "background"]),
  );
  expect(lanes.filter((l) => l === "priority").length).toBeGreaterThan(
    lanes.length / 2,
  );
  const selected = new Set(turns.map((r) => r.id));
  for (let i = 0; i < 11; i++) {
    const r = await claimDue(db);
    if (r) selected.add(r.id);
  }
  for (const id of ["background1", "ultra1", "dormant1", "nvidia"])
    expect(selected.has(id)).toBe(true);
  expect(await claimDue(db)).toBeUndefined();
  await db`update rwabit.asset set schedule='{"firstInspected":"fixture"}' where id like 'discovery%'`;
  await announceDiscovery(db);
  await announceDiscovery(db);
  expect(
    await db`select id from rwabit.control where id='initial-market-discovery-completed'`,
  ).toHaveLength(1);
  expect((await workerStatus(db)).initialDiscovery.percent).toBe(100);
});

it("resumes pool pagination across restarts, withholds incomplete evidence and refreshes due pools together", async () => {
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
  await dexMaintenance(db, provider);
  const [pending] =
    await db`select data from rwabit.control where id like 'dex-job:%'`;
  expect(pending.data).toMatchObject({ complete: false, page: 2 });
  await dexMaintenance(db, provider);
  expect((await assetProofs(db, "nvidia")).length).toBe(2);
  expect(await dexMaintenance(db, provider)).toBe(false);
  expect(pages).toHaveLength(2);
  await db`update rwabit.control set at=now()-interval '2 days' where id like 'dex-pool:%'`;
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
it("shares two complete exchange pages across five due assets and reuses cached packets after restart", async () => {
  const { sharedCex, batchKey } = await import("../src/worker/cex-batch");
  const ids = Array.from({ length: 5 }, (_, i) => "batch-" + i);
  for (const id of ids) {
    const tokens = [
      {
        id,
        mint: (await import("@solana/addresses"))
          .getAddressDecoder()
          .decode(new Uint8Array(32).fill(ids.indexOf(id) + 3)),
        issuer: "xstocks-ecosystem",
        symbol: "TEST",
      },
    ];
    const schedule = {
      fullAt: Date.now(),
      fingerprint: id,
      batchCoverage: {
        coins: [id],
        venues: ["a", "b"],
        keys: ["a", "b"].map((v) => batchKey(id, v, "usd-coin")),
      },
    };
    await db`insert into rwabit.asset(id,name,symbol,tokens,verified,partial,due,data,schedule) values(${id},${id},'TEST',${JSON.stringify(tokens)}::text::jsonb,true,false,now(),jsonb_build_object('listing',jsonb_build_object('expires',now()+interval '1 day')),${JSON.stringify(schedule)}::text::jsonb)`;
  }
  const provider = new Provider(db);
  const get = vi.spyOn(provider, "get").mockImplementation(async (path) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const id = path.split("/")[2];
    return {
      tickers: path.startsWith("/rwas/")
        ? ["a", "b"].map((v) => ({ ...ticker(v), coin_id: id }))
        : ids.map((coin) => ({ ...ticker(id), coin_id: coin })),
    };
  });
  const began = performance.now();
  for (const id of ids) {
    const [row] = await db`select * from rwabit.asset where id=${id}`;
    await provider.get("/rwas/" + row.id + "/tickers?page=1");
  }
  const serialMs = performance.now() - began;
  expect(get).toHaveBeenCalledTimes(5);
  get.mockClear();
  const batchedAt = performance.now();
  for (const id of ids) {
    const [row] = await db`select * from rwabit.asset where id=${id}`;
    const packet = await sharedCex(db, provider, row, id);
    expect(packet?.rows).toHaveLength(2);
  }
  console.info(
    "Offline source selection, five stocks and 100 ms fixture latency",
    {
      serialMs: Math.round(serialMs),
      sharedMs: Math.round(performance.now() - batchedAt),
    },
  );
  expect(get).toHaveBeenCalledTimes(2);
  expect(
    (await db`select data from rwabit.control where id='cex-last-batch'`)[0]
      .data,
  ).toMatchObject({ requests: 2, satisfied: 5, estimatedAvoided: 3 });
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
