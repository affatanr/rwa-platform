import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  coverage: vi.fn(async () => "ready"),
  balances: vi.fn(async () => new Map()),
}));
vi.mock("../src/db/client", () => {
  const tag = Object.assign(
    (parts: TemplateStringsArray, ...values: unknown[]) => ({
      then: (
        resolve: (value: unknown) => unknown,
        reject?: (error: unknown) => unknown,
      ) =>
        Promise.resolve()
          .then(() => mocks.query(parts, ...values))
          .then(resolve, reject),
    }),
    { array: (v: unknown) => v },
  );
  return { sql: () => tag };
});
vi.mock("../src/db/readiness", () => ({ coverageSchema: mocks.coverage }));
vi.mock("../src/db/egress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/db/egress")>()),
  cacheTTL: () => 120000,
  guardWebRead: vi.fn(),
}));
vi.mock("../src/lib/portfolio", () => ({ balances: mocks.balances }));

beforeEach(() => {
  vi.resetModules();
  mocks.query.mockReset().mockResolvedValue([]);
  mocks.coverage.mockClear();
  mocks.balances.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("coalesces concurrent reads, expires observations, and retries failed loads", async () => {
  const { ReadCache } = await import("../src/db/reads");
  vi.useFakeTimers();
  const cache = new ReadCache();
  const load = vi.fn(async () => ({ rows: [1] }));
  await Promise.all(
    Array.from({ length: 30 }, () => cache.get("a", 12000, load)),
  );
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(12000);
  await cache.get("a", 12000, load);
  expect(load).toHaveBeenCalledTimes(2);
  const fail = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue([]);
  await expect(cache.get("b", 12000, fail)).rejects.toThrow("offline");
  await cache.get("b", 12000, fail);
  expect(fail).toHaveBeenCalledTimes(2);
});

it("bounds entries and bytes including Map-based history payloads", async () => {
  const { ReadCache } = await import("../src/db/reads");
  const cache = new ReadCache(2, 100);
  const load = vi.fn(async () => "small");
  for (const key of ["a", "b", "c", "a"]) await cache.get(key, 60000, load);
  expect(load).toHaveBeenCalledTimes(4);
  const large = vi.fn(async () => new Map([["bar", "x".repeat(101)]]));
  await cache.get("large", 60000, large);
  await cache.get("large", 60000, large);
  expect(large).toHaveBeenCalledTimes(2);
});

it("applies digest deltas and removals, coalesces probes, and never serves through a failed probe", async () => {
  const { DigestReadCache } = await import("../src/db/reads");
  const cache = new DigestReadCache<{ price: string }>();
  const load = vi
    .fn()
    .mockResolvedValueOnce([
      { id: "a", digest: "v1", data: { price: "100" } },
      { id: "b", digest: "v1", data: { price: "101" } },
    ])
    .mockResolvedValueOnce([{ id: "b", digest: "v2", data: { price: "102" } }])
    .mockRejectedValueOnce(Error("probe failed"))
    .mockResolvedValueOnce([{ id: "b", digest: null, data: null }]);
  await Promise.all(
    Array.from({ length: 10 }, () => cache.read("scanner", load)),
  );
  expect(load).toHaveBeenCalledTimes(1);
  expect(await cache.read("scanner", load)).toEqual([
    { price: "100" },
    { price: "102" },
  ]);
  expect(load.mock.calls[1][0]).toEqual({ a: "v1", b: "v1" });
  await expect(cache.read("scanner", load)).rejects.toThrow("probe failed");
  expect(await cache.read("scanner", load)).toEqual([{ price: "100" }]);
  const empty = vi
    .fn()
    .mockResolvedValueOnce([{ id: "a", digest: null, data: null }])
    .mockResolvedValue([]);
  expect(await cache.read("scanner", empty)).toEqual([]);
  await cache.read("scanner", empty);
  expect(empty.mock.calls[1][0]).toEqual({});
});

it("evicts digest scopes by entries and payload bytes rather than retaining growing catalogs", async () => {
  const { DigestReadCache } = await import("../src/db/reads");
  const cache = new DigestReadCache<string>(1, 100);
  const load = vi.fn(async (_known: Record<string, string>) => [
    { id: "a", digest: "v1", data: "small" },
  ]);
  await cache.read("scanner", load);
  await cache.read("detail", load);
  await cache.read("scanner", load);
  expect(load.mock.calls[2][0]).toEqual({});
  const large = vi.fn(async (_known: Record<string, string>) => [
    { id: "a", digest: "v2", data: "x".repeat(200) },
  ]);
  await cache.read("scanner", large);
  await cache.read("scanner", large);
  expect(large.mock.calls[1][0]).toEqual({});
});

it("shares overlapping market history reads across table filters and retries errors", async () => {
  const { marketTrends } = await import("../src/db/reads");
  mocks.query.mockImplementation(async (_parts, ...values) =>
    (values.find(Array.isArray) as string[]).map((market: string) => ({
      market,
      points: [[Date.parse("2026-12-15T00:00:00Z"), "100"]],
    })),
  );
  const pages = await Promise.all(
    Array.from({ length: 20 }, () => marketTrends(["a", "b", "a"])),
  );
  expect(mocks.query).toHaveBeenCalledTimes(1);
  expect(pages[0]).toHaveLength(2);
  await marketTrends(["b", "c"]);
  expect(mocks.query).toHaveBeenCalledTimes(2);
  expect(mocks.query.mock.calls[1].slice(1).find(Array.isArray)).toEqual(["c"]);
  mocks.query.mockRejectedValueOnce(Error("offline"));
  await expect(marketTrends(["error"])).rejects.toThrow("offline");
  await marketTrends(["error"]);
  expect(mocks.query).toHaveBeenCalledTimes(4);
});

async function request(path: string) {
  const { GET } = await import("../src/app/api/[...path]/route");
  const url = new URL("http://localhost/api/" + path);
  return GET(new NextRequest(url), {
    params: Promise.resolve({ path: url.pathname.slice(5).split("/") }),
  });
}

it("uses the bounded coverage check for health and ignores metadata cache busters", async () => {
  for (let i = 0; i < 10; i++) {
    expect((await request("health?q=" + i)).status).toBe(200);
    expect((await request("quotes?q=" + i)).status).toBe(200);
  }
  expect(mocks.coverage).toHaveBeenCalledTimes(1);
  expect(mocks.query).toHaveBeenCalledTimes(1);
});

it("canonicalizes filter order and caps market responses at 12 seconds in reduced mode", async () => {
  vi.useFakeTimers();
  await request("opportunities?mode=exchange&q=a");
  await request("opportunities?q=a&unused=1&mode=exchange");
  expect(mocks.query).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(12000);
  await request("opportunities?mode=exchange&q=a");
  expect(mocks.query).toHaveBeenCalledTimes(2);
});

it("preserves private wallet cache isolation and never loads disabled TradFi", async () => {
  vi.stubEnv("TRADFI_ENABLED", "false");
  const a = "11111111111111111111111111111111",
    b = "So11111111111111111111111111111111111111112";
  for (const address of [a, a, b]) {
    const response = await request("portfolio?address=" + address);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  }
  expect(mocks.balances).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 3; i++) await request("opportunities?mode=tradfi&q=" + i);
  expect(mocks.query).not.toHaveBeenCalled();
});

it("sheds uncached reads under sustained pressure while preserving health and warm responses", async () => {
  const { guardWebRead, ReadBudgetExceeded } = await import("../src/db/egress");
  expect((await request("quotes")).status).toBe(200);
  vi.mocked(guardWebRead).mockImplementation(() => {
    throw new ReadBudgetExceeded();
  });
  expect((await request("quotes")).status).toBe(200);
  expect((await request("health")).status).toBe(200);
  for (const path of ["venues", "opportunities?mode=issuer"]) {
    const response = await request(path);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
  }
  expect(mocks.query).toHaveBeenCalledTimes(1);
});
