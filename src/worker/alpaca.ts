const paper = "https://paper-api.alpaca.markets/v2/";
const stocks = "https://data.alpaca.markets/v2/stocks/";
const paths = {
  assets: paper + "assets",
  calendar: paper + "calendar",
  clock: paper + "clock",
  snapshots: stocks + "snapshots",
  trades: stocks + "trades/latest",
  quotes: stocks + "quotes/latest",
  bars: stocks + "bars",
};
type Endpoint = keyof typeof paths;

export class AlpacaFailure extends Error {
  constructor(
    readonly endpoint: Endpoint,
    readonly reason:
      | "timeout"
      | "network"
      | "invalid response"
      | "rate limited"
      | "missing keys"
      | "HTTP",
    readonly status?: number,
    readonly retryMs = 0,
  ) {
    super(endpoint + " " + reason + (status ? " " + status : ""));
  }
}

export function hasStockKeys() {
  return [process.env.ALPACA_API_KEY, process.env.ALPACA_API_SECRET].every(
    (key) => !!key && !/\s/.test(key),
  );
}
// Verified as a single successful IEX snapshot request for this inventory.
export const stockBatchSize = 678;
export function symbolBatches(symbols: string[]) {
  const batches: string[][] = [];
  let length = 0;
  for (const s of new Set(symbols)) {
    // Stay below the request-line limit including percent-encoded commas.
    if (
      !batches.length ||
      batches.at(-1)!.length >= stockBatchSize ||
      length + s.length + 3 > 7500
    ) {
      batches.push([]);
      length = 0;
    }
    length += s.length + 3;
    batches.at(-1)!.push(s);
  }
  return batches;
}

// One conservative rolling window across both hosts. A large clock/calendar
// limit does not authorize raising the data allowance. No internal retry loop.
export class StockWindow {
  private starts: number[] = [];
  private limit = 200;
  private until = 0;
  private reset = 0;
  private remaining = Infinity;
  private elapsed = 0;
  private inFlight = 0;
  readonly calls: Partial<Record<Endpoint, number>> = {};
  readonly failures: Partial<Record<Endpoint, number>> = {};
  waitMs(name: Endpoint, now: number) {
    this.starts = this.starts.filter((t) => t > now - 60000);
    if (now >= this.reset) this.remaining = Infinity;
    const reserve =
      name === "bars" ? Math.min(5, Math.floor(this.limit * 0.025)) : 0;
    const target = Math.max(1, Math.floor(this.limit * 0.95) - reserve);
    // A lower header limit may require more than one start to age out.
    return Math.max(
      0,
      this.until - now,
      this.starts.length >= target
        ? this.starts[this.starts.length - target] + 60000 - now
        : 0,
      this.remaining <= reserve ? this.reset - now : 0,
    );
  }
  reserve(name: Endpoint, now: number) {
    const delay = this.waitMs(name, now);
    if (delay > 0) {
      throw new AlpacaFailure(name, "rate limited", 429, Math.max(1000, delay));
    }
    this.starts.push(now);
    this.remaining--;
    this.inFlight++;
    this.calls[name] = (this.calls[name] ?? 0) + 1;
  }
  observe(headers: Headers, now: number) {
    const limit = Number(headers.get("x-ratelimit-limit"));
    if (Number.isSafeInteger(limit) && limit > 0)
      this.limit = Math.min(200, this.limit, limit);
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    const left = Number(headers.get("x-ratelimit-remaining"));
    if (
      headers.has("x-ratelimit-remaining") &&
      Number.isInteger(left) &&
      left >= 0 &&
      reset > now &&
      reset <= now + 86400000
    ) {
      this.reset = Math.max(this.reset, reset);
      this.remaining = Math.min(
        this.remaining,
        Math.max(0, left - this.inFlight + 1),
      );
    }
  }
  finish(name: Endpoint, started: number, error?: AlpacaFailure) {
    this.inFlight--;
    const now = Date.now();
    this.elapsed = Math.round(this.elapsed * 0.8 + (now - started) * 0.2);
    if (!error) return;
    this.failures[name] = (this.failures[name] ?? 0) + 1;
    if (error.status === 429 || error.status === 401 || error.status === 403)
      this.until = Math.max(
        this.until,
        now + (error.status === 429 ? Math.max(60000, error.retryMs) : 1800000),
      );
  }
  get historyDelay() {
    return Math.max(
      this.waitMs("bars", Date.now()),
      this.elapsed > 4000 ? 2000 : 250,
    );
  }
  stats() {
    return {
      calls: this.calls,
      failures: this.failures,
      limit: this.limit,
      latencyMs: this.elapsed,
      pausedUntil: this.until || null,
      active: this.inFlight,
    };
  }
}
export const stockWindow = new StockWindow();

// Worker and explicit local diagnostics share the same read-only allowlist.
// No caller-controlled host, redirects or automatic HTTP retries.
export async function alpacaRead(
  endpoint: Endpoint,
  params: Record<string, string> = {},
  limits?: (rpm: number) => void,
): Promise<unknown> {
  if (!hasStockKeys()) throw new AlpacaFailure(endpoint, "missing keys");
  const url = new URL(paths[endpoint]);
  url.search = new URLSearchParams(params).toString();
  if (paths[endpoint].startsWith(stocks)) url.searchParams.set("feed", "iex");
  const started = Date.now();
  stockWindow.reserve(endpoint, started);
  let failure: AlpacaFailure | undefined;
  const signal = AbortSignal.timeout(8000);
  try {
    const res = await fetch(url, {
      redirect: "error",
      signal,
      headers: {
        "APCA-API-KEY-ID": process.env.ALPACA_API_KEY!,
        "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET!,
      },
    });
    stockWindow.observe(res.headers, Date.now());
    const rate = Number(res.headers.get("x-ratelimit-limit"));
    if (Number.isSafeInteger(rate) && rate > 0) limits?.(rate);
    if (!res.ok) {
      const retry = res.headers.get("retry-after");
      const wait =
        retry && /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : retry
            ? Date.parse(retry) - Date.now()
            : 0;
      const reset =
        Number(res.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      const retryMs =
        res.status === 429
          ? Math.min(86400000, Math.max(0, wait || 0, reset || 0))
          : 0;
      await res.body?.cancel();
      throw new AlpacaFailure(endpoint, "HTTP", res.status, retryMs);
    }
    return await res.json();
  } catch (e) {
    failure =
      e instanceof AlpacaFailure
        ? e
        : new AlpacaFailure(
            endpoint,
            signal.aborted || (e instanceof Error && e.name === "TimeoutError")
              ? "timeout"
              : e instanceof SyntaxError
                ? "invalid response"
                : "network",
          );
    throw failure;
  } finally {
    stockWindow.finish(endpoint, started, failure);
  }
}
