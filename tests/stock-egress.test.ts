import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { afterEach, expect, it, vi } from "vitest";
import { alpacaRead } from "../src/worker/alpaca";
import { sessionOf } from "../src/lib/tradfi";
import { stockHistoryStep } from "../src/worker/stock-history";

vi.mock("../src/worker/alpaca", async (original) => ({
  ...(await original<typeof import("../src/worker/alpaca")>()),
  alpacaRead: vi.fn(),
  hasStockKeys: () => true,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.mocked(alpacaRead).mockReset();
});

it("filters caught-up and occupied history in PostgreSQL, revalidates mappings and bounds idle work", async () => {
  const pg = new PGlite();
  await pg.exec(`create schema rwabit;
    create table rwabit.control(id text primary key, data jsonb, at timestamptz default now());
    create table rwabit.eligible_asset(id text primary key, symbol text, data jsonb);
    create table rwabit.market(asset text);`);
  const now = Date.parse("2026-11-27T18:05:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  for (const flag of [
    "TRADFI_ENABLED",
    "TRADFI_DISPLAY_APPROVED",
    "TRADFI_REDISTRIBUTION_CONFIRMED",
  ])
    vi.stubEnv(flag, "true");
  vi.mocked(alpacaRead).mockResolvedValue({ bars: {}, next_page_token: null });
  const queries: {
    sql: string;
    rows: Record<string, unknown>[];
    bytes: number;
  }[] = [];
  const errors: unknown[] = [];
  const tag = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const sql = parts.reduce(
      (text, part, i) => text + (i ? "$" + i : "") + part,
      "",
    );
    try {
      const result = await pg.query<Record<string, unknown>>(
        sql,
        values.map((v) => (Array.isArray(v) ? `{${v.join(",")}}` : v)),
      );
      queries.push({
        sql,
        rows: result.rows,
        bytes: Buffer.byteLength(JSON.stringify(result.rows)),
      });
      return result.rows;
    } catch (error) {
      errors.push(error);
      throw error;
    }
  };
  const db = Object.assign(tag, {
    array: (value: string[]) => value,
    begin: async (fn: (tx: typeof tag) => Promise<unknown>) => fn(tag),
  }) as unknown as Sql;
  const put = (id: string, data: unknown) =>
    pg.query(
      "insert into rwabit.control(id,data) values($1,$2::jsonb) on conflict(id) do update set data=excluded.data",
      [id, JSON.stringify(data)],
    );
  const leader = { verifyLease: vi.fn(async () => {}) };
  try {
    const sessions = [
      "2026-10-28",
      "2026-11-25",
      "2026-11-27",
      "2026-11-30",
    ].map((date) =>
      sessionOf({
        date,
        open: "09:30",
        close: date.endsWith("27") ? "13:00" : "16:00",
      }),
    );
    await put("stock-history-calendar", { checked: now, sessions });
    await pg.exec(`insert into rwabit.eligible_asset
      select 'asset'||i,'S'||i,jsonb_build_object('listing',jsonb_build_object(
        'security','Example '||i,'exchange','N','expires','2099-01-01T00:00:00Z'))
      from generate_series(0,666) i;
      insert into rwabit.control(id,data)
      select 'stock-ref:'||id,jsonb_build_object('instrument','instrument'||substring(id from 6),
        'key',jsonb_build_array(id,symbol,data->'listing'->>'security',data->'listing'->>'exchange')::text)
      from rwabit.eligible_asset;`);
    await pg.query(
      `insert into rwabit.control(id,data)
      select 'stock-history-progress:instrument'||i,$1::jsonb from generate_series(0,666) i`,
      [
        JSON.stringify({
          f: Math.floor(now / 300000) * 300000,
          h: Math.floor(now / 3600000) * 3600000,
        }),
      ],
    );
    const baseline =
      await pg.query(`select a.symbol,c.data->>'instrument' instrument,p.data history,
      exists(select 1 from rwabit.market m where m.asset=a.id) markets
      from rwabit.eligible_asset a join rwabit.control c on c.id='stock-ref:'||a.id
      left join rwabit.control p on p.id='stock-history-progress:'||(c.data->>'instrument')`);
    const beforeBytes = Buffer.byteLength(JSON.stringify(baseline.rows));
    const wait = await stockHistoryStep(db, leader);
    expect(errors).toEqual([]);
    expect(wait).toBe(305000);
    expect(alpacaRead).not.toHaveBeenCalled();
    const candidateQueries = () =>
      queries.filter((q) => q.sql.includes("with occupied"));
    expect(candidateQueries()[0].rows).toEqual([]);
    expect(beforeBytes).toBeGreaterThan(70000);
    expect(candidateQueries()[0].bytes).toBe(2);

    // An unfinished job must keep its exact page and be checked even though
    // its unfinished historical range is excluded from new candidates.
    await put("stock-history-progress:instrument0", {
      f: Math.floor(now / 300000) * 300000,
      h: now - 86400000,
    });
    await put("stock-history-job:0", {
      range: "h",
      start: now - 86400000,
      end: now,
      members: [{ instrument: "instrument0", symbol: "S0" }],
      page: "resume",
      pages: 1,
      next: now,
      failures: 0,
    });
    await put("stock-history", { next: now, failures: 0 });
    await stockHistoryStep(db, leader);
    expect(errors).toEqual([]);
    expect(candidateQueries().at(-1)!.rows).toEqual([]);
    expect(alpacaRead).toHaveBeenCalledWith(
      "bars",
      expect.objectContaining({ symbols: "S0", page_token: "resume" }),
    );
    expect(
      queries.filter((q) => q.sql.includes("id='stock-history-calendar'")),
    ).toHaveLength(1);

    // Expiring/changing the exact listing invalidates the saved provider page.
    await put("stock-history-job:0", {
      range: "h",
      start: now - 86400000,
      end: now,
      members: [{ instrument: "instrument0", symbol: "WRONG" }],
      page: "invalid",
      pages: 1,
      next: now,
      failures: 0,
    });
    await put("stock-history", { next: now, failures: 0 });
    await stockHistoryStep(db, leader);
    expect(errors).toEqual([]);
    expect(alpacaRead).toHaveBeenCalledTimes(1);
    expect(
      (
        await pg.query(
          "select from rwabit.control where id='stock-history-job:0'",
        )
      ).rows,
    ).toHaveLength(0);

    // New mappings with no progress still checkpoint empty ranges and request
    // genuine missing sessions; one initial mapping must never be filtered out.
    await pg.query(
      "delete from rwabit.control where id='stock-history-progress:instrument1'",
    );
    await put("stock-history", { next: now, failures: 0 });
    await stockHistoryStep(db, leader);
    expect(errors).toEqual([]);
    expect(candidateQueries().at(-1)!.rows).toHaveLength(1);
    expect(alpacaRead).toHaveBeenCalledTimes(3);
    expect(
      (
        await pg.query(
          "select data from rwabit.control where id='stock-history-progress:instrument1'",
        )
      ).rows[0],
    ).toMatchObject({
      data: {
        f: Math.floor(now / 300000) * 300000,
        h: Math.floor(now / 3600000) * 3600000,
      },
    });
    console.info("Stock history synthetic candidate payload:", {
      instruments: 667,
      beforeBytes,
      afterBytes: candidateQueries()[0].bytes,
    });
  } finally {
    vi.useRealTimers();
    await pg.close();
  }
});
