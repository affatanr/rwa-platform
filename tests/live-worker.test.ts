// Exercise the actual scheduler and PostgreSQL paths. No production connection
// or external network is used. Only the provider responses are fixtures.
import { expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { getAddressDecoder } from "@solana/addresses";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { createConnection } from "node:net";
import { runScan, planWork, runDex } from "../src/worker/pipeline";
import { claimDue } from "../src/worker/queue";
import { setTimeout as sleep } from "node:timers/promises";
import { liveWorker } from "../src/worker/live";
import { Provider } from "../src/worker/budget";
import { rebalance } from "../src/worker/ranking";
import { listingKey, tradingDate } from "../src/lib/tradfi";
import { catalogPage, opportunities } from "../src/db/reads";
import { issuerPage } from "../src/db/cross-issuer";
import { stockPage } from "../src/db/stock";

let db: ReturnType<typeof postgres>;
vi.mock("../src/db/client", () => ({ sql: () => db }));

it("recovers all three scanners on one connection while IEX history is blocked, then drains and releases claims", async () => {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  let bytes = 0,
    statements = 0;
  const transport = {
    socket: () => {
      const socket = createConnection({
        host: "127.0.0.1",
        port: Number(server.getServerConn().split(":").at(-1)),
      });
      socket.on("data", (chunk) => {
        bytes += chunk.length;
      });
      return socket;
    },
    debug: () => statements++,
  };
  async function measure(label: string, operation: () => Promise<unknown>) {
    const start = bytes,
      queries = statements;
    await operation();
    console.info(label, {
      bytes: bytes - start,
      queries: statements - queries,
    });
    return bytes - start;
  }
  db = postgres("postgres://postgres@" + server.getServerConn() + "/postgres", {
    ...transport,
    max: 1,
    prepare: false,
    onnotice: () => {},
  });
  const stop = new AbortController(),
    history = Promise.withResolvers<void>();
  let running: Promise<void> | undefined;
  try {
    await migrate(drizzle(db), {
      migrationsFolder: "drizzle",
      migrationsSchema: "rwabit_migrations",
    });
    const now = Date.now(),
      day = 86400000,
      iso = (offset: number) => new Date(now + offset).toISOString();
    for (const key of [
      "TRADFI_ENABLED",
      "TRADFI_DISPLAY_APPROVED",
      "TRADFI_REDISTRIBUTION_CONFIRMED",
    ])
      vi.stubEnv(key, "true");
    for (const key of [
      "COINGECKO_PRO_API_KEY",
      "ALPACA_API_KEY",
      "ALPACA_API_SECRET",
    ])
      vi.stubEnv(key, "fixture");
    vi.stubEnv("COINGECKO_PERIOD_START", iso(-day));
    vi.stubEnv("COINGECKO_PERIOD_END", iso(28 * day));
    vi.stubEnv("COINGECKO_PERIOD_OPENING_USED", "0");
    const symbols = ["FA", "FB", "FC", "FD", "FE", "FF", "FG", "FH"];
    const sessions = [-1, 0, 1].map((k) => ({
      date: tradingDate(now + k * day),
      open: now + k * day - 3600000,
      close: now + k * day + 3600000,
    }));
    const data: Record<string, unknown> = {
      "listing-refresh": { retryAt: now + day },
      "catalog-listed-v2": 8,
      "issuer-directory-v1": {},
      "solana-dexes-v2": {},

      "venue:beta": { kind: "CEX" },
      "stock-calendar": { checked: now, sessions },
      "stock-history-calendar": { checked: now, sessions },
      "stock-directory": {
        version: 2,
        checked: now,
        instruments: symbols.map((symbol) => ({
          id: symbol,
          symbol,
          exchange: "NASDAQ",
          class: "us_equity",
          status: "active",
          name: "Fixture " + symbol,
        })),
      },
    };
    for (const [i, symbol] of symbols.entries()) {
      const asset = {
        id: symbol,
        name: "Fixture " + symbol,
        symbol,
        listing: {
          exchange: "NASDAQ",
          security: "Fixture " + symbol + " Common Stock",
          asOf: iso(0).slice(0, 10),
          expires: iso(day),
        },
      };
      const tokens = ["xstocks-ecosystem", "ondo-tokenized-assets"].map(
        (issuer, k) => ({
          id: symbol + k,
          mint: getAddressDecoder().decode(
            new Uint8Array(32).fill(i * 2 + k + 1),
          ),
          symbol: symbol + k,
          issuer,
          issuerName: issuer,
        }),
      );
      data["chart-review:" + symbol] = "local";
      data["stock-ref:" + symbol] = {
        key: listingKey(asset),
        instrument: symbol,
        reference: null,
        checked: now - day,
      };
      await db`insert into rwabit.asset(id,name,symbol,data,tokens,verified,tier,due,scanned,mapped,schedule) values(${symbol},${asset.name},${symbol},${JSON.stringify(asset)}::text::jsonb,${JSON.stringify(tokens)}::text::jsonb,true,2,now()-interval '1 hour',now()-interval '2 hours',now(),'{"markets":3,"routes":1,"assigned":true,"interval":180}')`;
    }
    await db`insert into rwabit.control(id,data,at) select key,value,now()-case when key like 'stock-ref:%' then interval '1 day' else interval '0' end from jsonb_each(${JSON.stringify(data)}::text::jsonb)`;
    const issued: string[] = [];
    let alphaVerifications = 0;
    let active = 0,
      peak = 0,
      pages = 0,
      completed = 0;
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const u = new URL(input);
      if (u.pathname.endsWith("/exchanges/alpha")) {
        alphaVerifications++;
        return Response.json({ centralized: true });
      }
      if (u.pathname.endsWith("/key"))
        return Response.json({
          monthly_call_credit: 500000,
          current_remaining_monthly_calls: 499999,
          rate_limit_request_per_minute: 500,
        });
      if (u.pathname.endsWith("/snapshots"))
        return Response.json(
          Object.fromEntries(
            symbols.map((s) => [s, { latestTrade: { p: 100, t: iso(0) } }]),
          ),
        );
      if (u.pathname.endsWith("/bars")) {
        pages++;
        await history.promise;
        return Response.json({ bars: {}, next_page_token: null });
      }
      if (!u.pathname.endsWith("/tickers"))
        return new Response(null, { status: 503 });
      const symbol = u.pathname.split("/").at(-2)!;
      issued.push(symbol);
      peak = Math.max(peak, ++active);
      await sleep(180);
      active--;
      const ticker = (venue: string, k: number, price: number) => ({
        market: { identifier: venue, name: venue },
        coin_id: symbol + k,
        base: symbol + k,
        target: "USDC",
        target_coin_id: "usd-coin",
        last: price,
        converted_last: { usd: price },
        converted_volume: { usd: 5000 },
        last_traded_at: iso(0),
        last_fetch_at: iso(0),
        is_anomaly: false,
        is_stale: false,
      });
      return Response.json({
        tickers: [
          ticker("alpha", 0, 99),
          ticker("beta", 0, 102),
          ticker("beta", 1, 105),
        ],
      });
    });
    const provider = new Provider(db);
    running = liveWorker(db, provider, stop.signal, async (_, n) => {
      completed = n;
    });
    await vi.waitFor(
      async () => {
        expect(
          await db`select id from rwabit.scan where not partial`,
        ).toHaveLength(symbols.length);
      },
      { interval: 100, timeout: 12000 },
    );
    expect(pages).toBe(2);
    expect(alphaVerifications).toBe(1);
    expect(issued.sort()).toEqual(symbols);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect((await opportunities(new URLSearchParams())).total).toBe(8);
    expect((await issuerPage(new URLSearchParams())).total).toBe(8);
    const tradfi = await stockPage(new URLSearchParams());
    expect(tradfi.total).toBe(24);
    expect(tradfi.summary).toMatchObject({
      highest: "5",
      lowest: "-1",
      stocks: 8,
    });
    const plan = await rebalance(db, true);
    expect(plan.counts.slice(0, 2)).toEqual([5, 3]);
    stop.abort();
    history.resolve();
    await running;
    expect(completed).toBe(8);
    // Measure actual loopback PostgreSQL replies after startup, excluding
    // fixture writes. Include a 96 KB issuer directory and warm claim metadata.
    await db`update rwabit.control set data=jsonb_build_object('padding',repeat('x',95000)) ||
      (select jsonb_object_agg(issuer,entries) from (select t->>'issuer' issuer,
        jsonb_object_agg(t->>'id',t->>'mint') entries from rwabit.asset a cross join lateral
        jsonb_array_elements(a.tokens)t group by 1) inventory) where id='issuer-directory-v1'`;
    await db`update rwabit.asset set due=now()+interval '1 hour',mapped=now()-interval '2 days'`;
    const legacy = await measure(
      "directory body",
      async () =>
        db`select data from rwabit.control where id='issuer-directory-v1'`,
    );
    for (const label of ["changed claim", "warm claim"]) {
      await db`update rwabit.asset set due=now(),schedule=schedule||'{"fullAt":0}'::jsonb where id='FA'`;
      const wire = await measure(label, async () =>
        expect(
          await runScan(
            db,
            provider,
            plan.intervals,
            { mode: "normal", bytes: 0, pauseHistory: false },
            true,
          ),
        ).toBe(true),
      );
      expect(wire).toBeLessThan(legacy / 8);
    }
    await db`update rwabit.control set at=now()-interval '1 minute' where id='tier-plan'`;
    await measure("planning", () => planWork(db, provider));
    await measure("empty claim", () => claimDue(db));
    await measure("pool probe", () => runDex(db, provider, false));
    await measure("exchange page", () => opportunities(new URLSearchParams()));
    const repeated = await measure("exchange repeat", () =>
      opportunities(new URLSearchParams()),
    );
    expect(repeated).toBeLessThan(500);
    const catalog = new URLSearchParams("sort=spread&dir=desc");
    await measure("catalog page", () => catalogPage(catalog));
    const catalogHit = await measure("catalog repeat", () =>
      catalogPage(catalog),
    );
    expect(catalogHit).toBeLessThan(500);
    expect(
      (await catalogPage(new URLSearchParams("sort=symbol&dir=desc"))).items[0]
        .symbol,
    ).toBe("FH");
    expect(
      await db`select id from rwabit.asset where schedule?'claimedDue'`,
    ).toHaveLength(0);
    expect(
      await db`select id from rwabit.control where id like 'stock-history-job:%'`,
    ).toHaveLength(0);
    expect((await db`select attempts from rwabit.quota`)[0].attempts).toBe(
      provider.attempts,
    );
  } finally {
    stop.abort();
    history.resolve();
    await running?.catch(() => {});
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await db.end();
    await server.stop();
    await pg.close();
  }
});
