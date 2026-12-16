import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { afterEach, expect, it, vi } from "vitest";
import type { Token } from "../src/lib/model";
import type { Provider } from "../src/worker/budget";
import { assetProofs, dexMaintenance } from "../src/worker/dex";
import { refreshDexTrades } from "../src/worker/dex-market";
import { stableMints } from "../src/worker/quotes";
import { proof } from "./pool-fixture";

// In-memory PostgreSQL only. Capture the JSON bytes returned by each statement;
// these are payload comparisons, not measurements of hosted wire traffic.
async function database() {
  const pg = await PGlite.create();
  await pg.exec(`create schema rwabit;
    create table rwabit.control(id text primary key,data jsonb,at timestamptz default now());
    create table rwabit.eligible_asset(id text,tokens jsonb,tier text,schedule jsonb);
    create table rwabit.eligible_market(asset text,mint text,venue text,data jsonb);`);
  const reads: { query: string; bytes: number; rows: number }[] = [];
  const tag = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.reduce(
      (s, part, i) => s + (i ? `$${i}` : "") + part,
      "",
    );
    const result = await pg.query(query, values);
    reads.push({
      query,
      bytes: Buffer.byteLength(JSON.stringify(result.rows)),
      rows: result.rows.length,
    });
    return result.rows;
  };
  const db = Object.assign(tag, {
    array: (value: unknown) => value,
    begin: async (run: (tx: Sql) => Promise<unknown>) =>
      run(db as unknown as Sql),
  }) as unknown as Sql;
  return { pg, db, reads };
}
const token: Token = {
  id: "fixture-token",
  mint: "So11111111111111111111111111111111111111112",
  issuer: "fixture-issuer",
  issuerName: "Fixture",
  symbol: "TEST",
};
afterEach(() => vi.restoreAllMocks());

it("does not repeatedly return reusable trade bodies and still expires them", async () => {
  const { pg, db, reads } = await database();
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();
  clock.mockReturnValue(now);
  try {
    const observed = new Date(now).toISOString();
    const proofs = ["raydium-clmm", "orca"].map((dex) => ({
      ...proof("fixture", token, dex, stableMints["usd-coin"].mint, observed),
      trades15m: 1,
    }));
    const entry = {
      asset: "fixture",
      coin: token.id,
      issuer: token.issuer,
      body: { data: Array(100).fill(null), meta: { next_cursor: null } },
      observed,
      next: now + 60000,
    };
    await db`insert into rwabit.control(id,data) values(${"dex-trades:" + token.mint},${JSON.stringify(entry)}::jsonb)`;
    const provider = {
      get: vi.fn(async () => ({ data: [], meta: { next_cursor: null } })),
      verifyLease: vi.fn(async () => {}),
    } as unknown as Provider;
    const run = () =>
      refreshDexTrades(db, provider, "fixture", [token], proofs, [], 120);
    await run();
    await run();
    expect(reads.filter((r) => r.query.includes('as "savedAt"'))).toHaveLength(
      1,
    );
    expect(provider.get).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 60001);
    await run();
    const queries = reads.filter((r) => r.query.includes('as "savedAt"'));
    expect(queries).toHaveLength(2);
    expect(queries[1].rows).toBe(0); // expired body stays in PostgreSQL
    expect(provider.get).toHaveBeenCalledOnce();
    // Evidence is still evaluated against current proofs on each cache replay.
    expect(
      (await refreshDexTrades(db, provider, "fixture", [token], [], [], 120))
        .requests,
    ).toBe(0);
  } finally {
    await pg.close();
  }
});

it("returns compact discovery candidates and hydrates only the selected pagination job", async () => {
  const { pg, db, reads } = await database();
  try {
    const now = Date.now();
    const job = `dex-job:fixture:${token.id}:${token.issuer}:${token.mint}`;
    const staged = Array.from({ length: 100 }, (_, i) => ({
      ...proof(
        "fixture",
        token,
        "orca",
        stableMints["usd-coin"].mint,
        new Date(now).toISOString(),
      ),
      pool: `fixture-pool-${i}`,
    }));
    await db`insert into rwabit.eligible_asset values('fixture',${JSON.stringify([token])}::jsonb,'HOT','{}')`;
    await db`insert into rwabit.control(id,data) values(${job},${JSON.stringify({ page: 2, staged, published: true })}::jsonb),('dex-last-batch','{"operation":"pools"}')`;
    const baseline = Buffer.byteLength(
      JSON.stringify(await db`select data from rwabit.control where id=${job}`),
    );
    const provider = {
      get: vi.fn(async () => ({ data: [] })),
      verifyLease: vi.fn(async () => {}),
    } as unknown as Provider;
    expect(await dexMaintenance(db, provider)).toMatchObject({
      operation: "deep",
      completed: 1,
    });
    const candidates = reads.find((r) => r.query.includes("c.data-'staged'"))!;
    expect(candidates.bytes).toBeLessThan(baseline / 10);
    expect(
      reads.filter((r) => r.query.includes("data->'staged' staged")),
    ).toHaveLength(1);
    const [saved] = await db`select data from rwabit.control where id=${job}`;
    expect(saved.data.found).toBe(100);
    expect(saved.data.staged).toEqual([]);
    console.info(
      `DEX synthetic candidate payload: ${baseline} -> ${candidates.bytes} JSON bytes; selected hydration is separate`,
    );
    await db`update rwabit.control set data=data || ${JSON.stringify({ page: 11, next: 0, staged })}::jsonb where id=${job}`;
    expect(await dexMaintenance(db, provider)).toBe(false);
    const [paused] = await db`select data from rwabit.control where id=${job}`;
    expect(paused.data.staged).toEqual(staged);
    expect(paused.data.reason).toBe(
      "Analyst entitlement required for saved page",
    );
    expect(provider.get).toHaveBeenCalledOnce();
  } finally {
    await pg.close();
  }
});

it("checks live proof validity while returning only a digest for unchanged results", async () => {
  const { pg, db, reads } = await database();
  try {
    const now = Date.now();
    const proofs = Array.from({ length: 12 }, (_, i) => ({
      ...proof(
        "fixture",
        token,
        "orca",
        stableMints["usd-coin"].mint,
        new Date(now).toISOString(),
      ),
      pool: `fixture-pool-${i}`,
    }));
    await db`insert into rwabit.eligible_asset values('fixture',${JSON.stringify([token])}::jsonb,'HOT','{}')`;
    for (const item of proofs)
      await db`insert into rwabit.control(id,data) values(${"dex-pool:" + item.pool},${JSON.stringify(item)}::jsonb)`;
    const first = await assetProofs(db, "fixture");
    expect(first).toHaveLength(12);
    expect(await assetProofs(db, "fixture")).toEqual(first);
    const packets = reads.filter((r) =>
      r.query.includes("fingerprint as materialized"),
    );
    expect(packets[1].bytes).toBeLessThan(packets[0].bytes / 10);
    console.info(
      `DEX synthetic proof payload: ${packets[0].bytes} -> ${packets[1].bytes} JSON bytes per unchanged read`,
    );
    first[0].verified = 0; // callers cannot mutate the cached proof snapshot
    expect((await assetProofs(db, "fixture"))[0].verified).toBeGreaterThan(0);
    await db`update rwabit.control set data=jsonb_set(data,'{trades15m}','7') where id=${"dex-pool:" + proofs[0].pool}`;
    expect((await assetProofs(db, "fixture"))[0].trades15m).toBe(7);
    expect(reads.at(-1)?.rows).toBe(1);
    // A catalog ownership conflict invalidates all matching proofs immediately.
    await db`insert into rwabit.eligible_asset values('conflict',${JSON.stringify([token])}::jsonb,'HOT','{}')`;
    expect(await assetProofs(db, "fixture")).toEqual([]);
    await db`delete from rwabit.eligible_asset where id='conflict'`;
    expect(await assetProofs(db, "fixture")).toHaveLength(12);
    vi.spyOn(Date, "now").mockReturnValue(now + 7 * 86400000 + 1);
    expect(await assetProofs(db, "fixture")).toEqual([]);
  } finally {
    await pg.close();
  }
});
