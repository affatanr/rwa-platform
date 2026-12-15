import { test, expect, type Page } from "@playwright/test";
import type { StockPage, StockRow } from "../../src/lib/stock";

// Explicit browser-only fixtures. All internal API requests are intercepted.
const at = "2026-12-11T20:00:00.000Z";
const base: StockRow = {
  asset: "fixture-stock",
  id: "fixture-market-a",
  symbol: "FIX",
  name: "Fixture Stock",
  image: null,
  issuerName: "Fixture Issuer A",
  reference: { price: "100", at, kind: "IEX close" },
  status: "Previous close",
  premium: "2",
  trend: [1, null, 1.5, 2],
  leg: {
    id: "fixture-market-a",
    asset: "fixture-stock",
    mint: "fixture-mint-a",
    coin: "fixture-token-a",
    issuer: "fixture-a",
    symbol: "FIXa",
    venue: "fixture-venue-a",
    name: "Fixture Venue A",
    kind: "DEX",
    quote: "USDC",
    quoteId: "usd-coin",
    price: "102",
    nativePrice: "102",
    volume: "12000",
    liquidity: "250000",
    up: null,
    down: null,
    at,
    fetched: at,
    observed: at,
    interval: 120,
    flag: false,
    url: null,
    logo: null,
  },
};
const second: StockRow = {
  ...base,
  id: "fixture-market-b",
  issuerName: "Fixture Issuer B",
  premium: "-1",
  leg: {
    ...base.leg,
    id: "fixture-market-b",
    issuer: "fixture-b",
    symbol: "FIXb",
    venue: "fixture-venue-b",
    name: "Fixture Venue B",
    price: "99",
    nativePrice: "99",
    volume: "1500",
  },
};
const other: StockRow = {
  ...base,
  asset: "other-stock",
  id: "other-market",
  symbol: "OTH",
  name: "Other Fixture Stock",
  premium: "1",
  leg: {
    ...base.leg,
    id: "other-market",
    asset: "other-stock",
    symbol: "OTHa",
    price: "101",
  },
};
const summary: StockPage["summary"] = {
  stocks: 2,
  markets: 3,
  highest: "2",
  lowest: "-1",
  session: "Closed",
  asOf: at,
  enabled: true,
};
function response(items: StockRow[], enabled = true): StockPage {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 25,
    summary: { ...summary, enabled },
  };
}
async function mockReads(
  page: Page,
  state: "enabled" | "disabled" | "error" | "empty" = "enabled",
  markets?: StockRow[],
) {
  await page.route(
    /^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/|localhost(?::\d+)?\/)/,
    (route) => route.abort(),
  );
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/venues")
      return route.fulfill({
        json: [
          { id: "fixture-venue-a", name: "Fixture Venue A", kind: "DEX" },
          { id: "fixture-venue-b", name: "Fixture Venue B", kind: "DEX" },
        ],
      });
    if (url.pathname.endsWith("/history"))
      return route.fulfill({
        json: {
          points: [
            { time: Date.parse(at) - 120000, low: 100, high: 101, spread: 1 },
            {
              time: Date.parse(at) - 60000,
              low: null,
              high: null,
              spread: null,
            },
            {
              time: Date.parse(at),
              low: 100,
              high: url.searchParams.get("market") === second.id ? 99 : 102,
              spread: url.searchParams.get("market") === second.id ? -1 : 2,
            },
          ],
        },
      });
    if (
      url.pathname === "/api/opportunities" ||
      url.pathname.startsWith("/api/tradfi/")
    ) {
      if (state === "error")
        return route.fulfill({
          status: 503,
          json: { error: "Fixture unavailable" },
        });
      if (state === "disabled" || state === "empty")
        return route.fulfill({ json: response([], state !== "disabled") });
      let items = url.pathname.endsWith("/other-stock")
        ? [other]
        : url.pathname.startsWith("/api/tradfi/")
          ? markets || [base, second]
          : [base, second, other];
      const q = url.searchParams.get("q")?.toLowerCase();
      if (q)
        items = items.filter((row) =>
          (row.symbol + " " + row.name).toLowerCase().includes(q),
        );
      const direction = url.searchParams.get("direction");
      if (direction)
        items = items.filter((row) =>
          direction === "premium"
            ? Number(row.premium) > 0
            : Number(row.premium) < 0,
        );
      return route.fulfill({ json: response(items) });
    }
    return route.fulfill({ json: {} });
  });
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
}
function queryMatches(path: string, key: string, value: string) {
  return (request: { url(): string }) => {
    const url = new URL(request.url());
    return url.pathname === path && url.searchParams.get(key) === value;
  };
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`TradFi table and history ${theme} ${width}`, async ({
      page,
    }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(
        (theme) =>
          localStorage.setItem("rwabit.v1.theme", JSON.stringify(theme)),
        theme,
      );
      await mockReads(page);
      await page.goto("/?mode=tradfi");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const credits = page.locator("main .marketAttribution");
      await expect(credits).toContainText("Stock reference from Alpaca (IEX)");
      await expect(credits).toContainText(
        "Token markets · Powered by CoinGecko API",
      );
      await expect(
        page.getByRole("columnheader", { name: "Stock reference" }),
      ).toBeVisible();
      await expect(
        page.getByRole("cell", { name: /Previous close/ }).first(),
      ).toBeVisible();
      await expect(page.getByRole("cell", { name: /\+2%/ })).toBeVisible();
      await expect(page.getByRole("cell", { name: /-1%/ })).toBeVisible();
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`tradfi-table-${theme}-${width}.png`),
        fullPage: true,
      });
      await page
        .getByRole("link", {
          name: "TradFi comparison for FIX on Fixture Venue A",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("heading", { name: "Fixture Stock FIX" }),
      ).toBeVisible();
      await expect(
        page.getByText("Stock session: Closed · Previous close"),
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Show Stock · USD/share",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Show Token · USD/token",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Signed premium / discount" }),
      ).toBeVisible();
      await expect(page.locator(".chart")).toHaveCount(2);
      await expect(credits).toHaveCount(2);
      for (const credit of await credits.all()) {
        await expect(credit).toBeVisible();
        await expect(credit).toContainText("Stock reference from Alpaca (IEX)");
        await expect(credit).toContainText(
          "On-chain data provided by GeckoTerminal",
        );
      }
      await page.getByRole("button", { name: "7D", exact: true }).click();
      await expect(page.getByText(/Hourly observations/)).toBeVisible();
      const historyRequest = page.waitForRequest(
        queryMatches("/api/tradfi/fixture-stock/history", "range", "30d"),
      );
      await page.getByRole("button", { name: "30D", exact: true }).click();
      await historyRequest;
      await page
        .getByRole("combobox", { name: "Token market", exact: true })
        .selectOption(second.id);
      await expect(page).toHaveURL(/market=fixture-market-b/);
      await expect(page.locator(".tradfiMetrics")).toContainText("-1%");
      await expect(
        page.getByRole("button", { name: "30D", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(`[data-market-id="${second.id}"]`)).toHaveClass(
        /tradfiSelectedMarket/,
      );
      await expect(page.locator(".tradfiDetail")).toContainText("Low volume");
      const tokenCard = page.locator(".detailGrid section").last();
      await expect(tokenCard).toContainText("Last trade");
      await expect(tokenCard).not.toContainText("Previous close");
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`tradfi-detail-${theme}-${width}.png`),
        fullPage: true,
      });
      await page
        .getByRole("link", { name: "TradFi vs DeFi scanner", exact: true })
        .click();
      await page
        .getByRole("link", {
          name: "TradFi comparison for OTH on Fixture Venue A",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("heading", { name: "Other Fixture Stock OTH" }),
      ).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}

test("TradFi search, filters, sort and persistent configurable columns", async ({
  page,
}) => {
  await mockReads(page);
  await page.goto("/?mode=tradfi");
  const searchRequest = page.waitForRequest(
    queryMatches("/api/opportunities", "q", "FIX"),
  );
  await page
    .getByRole("textbox", { name: "Search TradFi scanner" })
    .fill("FIX");
  await searchRequest;
  await page.getByRole("button", { name: /^Filters/ }).click();
  const dialog = page.getByRole("dialog", { name: "TradFi scanner filters" });
  await expect(
    dialog.getByText("Trading venues", { exact: false }).first(),
  ).toBeVisible();
  const filterRequest = page.waitForRequest(
    queryMatches("/api/opportunities", "direction", "discount"),
  );
  await dialog
    .getByRole("combobox", { name: "Direction", exact: true })
    .selectOption("discount");
  await filterRequest;
  await dialog
    .getByRole("combobox", { name: "Status", exact: true })
    .selectOption("all");
  const liquidityRequest = page.waitForRequest(
    queryMatches("/api/opportunities", "minDepth", "100"),
  );
  await dialog.getByLabel("Min. liquidity ($)", { exact: true }).fill("100");
  await liquidityRequest;
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("cell", { name: /-1%/ })).toBeVisible();
  const sortRequest = page.waitForRequest(
    queryMatches("/api/opportunities", "sort", "reference"),
  );
  await page
    .getByRole("button", { name: "Stock reference", exact: true })
    .click();
  await sortRequest;
  await expect(
    page.getByRole("columnheader", { name: "Stock reference" }),
  ).toHaveAttribute("aria-sort", "descending");
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await page
    .getByRole("switch", { name: "Pool liquidity", exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Move 1h trend earlier", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("columnheader", { name: "Pool liquidity", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("columnheader", { name: "Stock reference" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Pool liquidity", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Search TradFi scanner" }),
  ).toHaveValue("FIX");
});

for (const state of ["disabled", "empty", "error"] as const) {
  test(`TradFi ${state} state is explicit`, async ({ page }, testInfo) => {
    await mockReads(page, state);
    await page.goto("/?mode=tradfi");
    const title =
      state === "disabled"
        ? "Stock reference feed unavailable"
        : state === "error"
          ? "Stock comparisons unavailable"
          : "No matching stock comparisons";
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(page.locator(".tradfiTable tbody tr")).toHaveCount(0);
    if (state === "disabled")
      await expect(
        page.getByText(/display rights are not enabled/),
      ).toBeVisible();
    await noOverflow(page);
    await page.screenshot({
      path: testInfo.outputPath(`tradfi-${state}.png`),
      fullPage: true,
    });
  });
}

test("TradFi missing market keeps the requested identity and offers other markets", async ({
  page,
}) => {
  await mockReads(page);
  await page.goto("/tradfi/fixture-stock?market=missing-market");
  await expect(
    page.getByText("Stock comparison unavailable", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/market=missing-market/);
  await page
    .getByRole("link", {
      name: "Fixture Issuer B · Fixture Venue B",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/market=fixture-market-b/);
  await expect(
    page.getByRole("heading", { name: "Fixture Stock FIX" }),
  ).toBeVisible();
});

test("TradFi signed scanner sort preserves search and uses explicit global sort directions", async ({
  page,
}) => {
  await mockReads(page);
  await page.goto("/?mode=tradfi");
  await page
    .getByRole("textbox", { name: "Search TradFi scanner" })
    .fill("FIX");
  const sort = page.getByRole("combobox", {
    name: "Premium / discount sorting",
  });
  for (const dir of ["asc", "desc"]) {
    const request = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/opportunities" &&
        url.searchParams.get("sort") === "spread" &&
        url.searchParams.get("dir") === dir &&
        url.searchParams.get("q") === "FIX"
      );
    });
    await sort.selectOption(dir);
    await request;
    await expect(
      page.getByRole("columnheader", { name: "Premium / discount" }),
    ).toHaveAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
  }
  await expect(
    page.getByRole("textbox", { name: "Search TradFi scanner" }),
  ).toHaveValue("FIX");
});

test("TradFi complete market table sorts before pagination, retains pools and puts missing values last", async ({
  page,
}) => {
  const markets: StockRow[] = Array.from({ length: 28 }, (_, index) => ({
    ...base,
    id: `market-${String(index).padStart(2, "0")}`,
    premium: String(index - 15),
    status: index === 0 ? "Stale" : "Previous close",
    leg: {
      ...base.leg,
      id: `market-${index}`,
      pool: `fixture-pool-${index}`,
      price: String(80 + index),
      volume: null,
      liquidity: null,
    },
  }));
  const missing: StockRow = {
    ...base,
    id: "missing-values",
    premium: null,
    leg: { ...base.leg, price: "NaN" },
  };
  await mockReads(page, "enabled", [...markets, missing, markets[0]]);
  await page.goto("/tradfi/fixture-stock");
  const table = page.getByRole("region", {
    name: "Available token markets",
    exact: true,
  });
  const rows = table.locator("tbody tr");
  await expect(
    page.getByText("29 stored markets", { exact: false }),
  ).toBeVisible();
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toHaveAttribute("data-market-id", "market-00");
  await expect(rows.first()).toContainText("Stale");
  await expect(rows.first()).toContainText("fixture-pool-0");
  await expect(rows.first()).toContainText("—");
  const sort = page.getByRole("combobox", { name: "Sort token markets" });
  await sort.selectOption("highest");
  await expect(rows.first()).toHaveAttribute("data-market-id", "market-27");
  await sort.selectOption("premium");
  await expect(rows.first()).toContainText("+12%");
  await sort.selectOption("discount");
  await expect(rows.first()).toContainText("-15%");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.last()).toHaveAttribute("data-market-id", "missing-values");
  await sort.selectOption("lowest");
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toHaveAttribute("data-market-id", "market-00");
});

test("TradFi market row selection synchronizes cards, dropdown, history and market link", async ({
  page,
}) => {
  const linked = {
    ...second,
    leg: {
      ...second.leg,
      url: "https://example.com/fixture-market-b",
      liquidity: "42000",
    },
  };
  await mockReads(page, "enabled", [base, linked]);
  await page.goto("/tradfi/fixture-stock?market=fixture-market-a");
  const reference = page.locator(".detailGrid section").first();
  const initialReference = await reference.textContent();
  await page.getByRole("button", { name: "7D", exact: true }).click();
  const request = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname.endsWith("/history") &&
      url.searchParams.get("market") === second.id &&
      url.searchParams.get("range") === "7d"
    );
  });
  const choice = page.getByRole("button", {
    name: "Select Fixture Issuer B FIXb on Fixture Venue B",
    exact: true,
  });
  await choice.focus();
  await page.keyboard.press("Enter");
  await request;
  await expect(
    page.getByRole("combobox", { name: "Token market", exact: true }),
  ).toHaveValue(second.id);
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".tradfiMetrics")).toContainText("-1%");
  await expect(page.locator(".tradfiMetrics")).toContainText("$42K");
  await expect(page.locator(".detailGrid section").last()).toContainText("$99");
  await expect(
    page.locator(".detailGrid").getByRole("link", { name: "View market" }),
  ).toHaveAttribute("href", linked.leg.url!);
  await expect(reference).toHaveText(initialReference!);
  await expect(page.locator(".chart")).toHaveCount(2);
});
