import { afterEach, expect, it, vi } from "vitest";
import { duplicateTarget } from "../scripts/read-target";
import { alpacaRead, hasStockKeys } from "../src/worker/alpaca";
import { displayApproved } from "../src/lib/tradfi";
import { stockConfigured } from "../src/worker/stock";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function credentials() {
  vi.stubEnv("ALPACA_API_KEY", "fixture-key");
  vi.stubEnv("ALPACA_API_SECRET", "fixture-secret");
}

it("recovers only a single populated Session URL shadowed by a trailing empty duplicate for diagnostics", () => {
  const url = "postgresql://user@mock.pooler.supabase.com:5432/postgres";
  const line = "DATABASE_URL=" + url;
  expect(
    duplicateTarget(
      [
        line,
        "# DATABASE_URL=ignored",
        "TEST_DATABASE_URL=",
        "DATABASE_URL=",
      ].join("\r\n"),
    ),
  ).toBe(url);
  for (const text of [
    line,
    line + "\n" + line,
    "DATABASE_URL=\n" + line,
    line + "\n" + line + "\nDATABASE_URL=",
    line.replace("5432", "6543") + "\nDATABASE_URL=",
    line.replace(".supabase.com", ".supabase.com.invalid") + "\nDATABASE_URL=",
  ])
    expect(duplicateTarget(text)).toBeUndefined();
});

it("separates private checks from the licensed web and worker gates", () => {
  credentials();
  for (const enabled of [false, true])
    for (const approved of [false, true])
      for (const licensed of [false, true]) {
        vi.stubEnv("TRADFI_ENABLED", String(enabled));
        vi.stubEnv("TRADFI_DISPLAY_APPROVED", String(approved));
        vi.stubEnv("TRADFI_REDISTRIBUTION_CONFIRMED", String(licensed));
        expect(displayApproved()).toBe(enabled && approved && licensed);
        expect(stockConfigured()).toBe(enabled && approved && licensed);
      }
  vi.stubEnv("ALPACA_API_KEY", " ");
  expect(hasStockKeys()).toBe(false);
  expect(stockConfigured()).toBe(false);
});

it("uses bounded IEX reads and does not follow redirects or send keys in URLs", async () => {
  credentials();
  const fetcher = vi.fn(async (url: URL, options: RequestInit) => {
    expect(url.href).not.toContain("fixture");
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.headers).toEqual({
      "APCA-API-KEY-ID": "fixture-key",
      "APCA-API-SECRET-KEY": "fixture-secret",
    });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  for (const endpoint of [
    "quotes",
    "trades",
    "bars",
    "snapshots",
    "assets",
    "calendar",
    "clock",
  ] as const) {
    await alpacaRead(endpoint);
    const url = fetcher.mock.calls.at(-1)![0];
    const paper = ["assets", "calendar", "clock"].includes(endpoint);
    expect(url.origin).toBe(
      paper
        ? "https://paper-api.alpaca.markets"
        : "https://data.alpaca.markets",
    );
    expect(url.searchParams.get("feed")).toBe(paper ? null : "iex");
  }
});

it("redacts network and HTTP failures, preserves rate limit delays and never retries inside a request", async () => {
  credentials();
  const fn = vi
    .fn()
    .mockRejectedValueOnce(new Error("fixture-secret"))
    .mockResolvedValueOnce(new Response("fixture-key", { status: 401 }))
    .mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "600" } }),
    );
  vi.stubGlobal("fetch", fn);
  await expect(alpacaRead("quotes")).rejects.toMatchObject({
    message: "quotes network",
  });
  await expect(alpacaRead("snapshots")).rejects.toMatchObject({
    message: "snapshots HTTP 401",
  });
  await expect(alpacaRead("calendar")).rejects.toMatchObject({
    status: 429,
    reason: "rate limited",
  });
  expect(fn).toHaveBeenCalledTimes(2);
});
