import { test, expect, type Page } from "@playwright/test";
import type { Leg, Pair } from "../../src/lib/model";
const mint = "So11111111111111111111111111111111111111112";
async function fixture(page: Page) {
  const at = new Date().toISOString();
  const low: Leg = {
    id: "leg1",
    mint,
    coin: "sample-token",
    asset: "example",
    issuer: "test-issuer",
    symbol: "EXM",
    venue: "alpha",
    name: "Alpha",
    kind: "CEX",
    quote: "USDC",
    quoteId: "usd-coin",
    price: "100",
    volume: "1999",
    up: "200",
    down: "150",
    at,
    observed: at,
    fetched: at,
    interval: 120,
    flag: false,
    url: null,
    logo: null,
  };
  const high = {
    ...low,
    id: "leg2",
    venue: "delta",
    name: "Delta",
    kind: "DEX" as const,
    price: "101",
  };
  const p: Pair = {
    id: "fixture",
    asset: "example",
    name: "Example stock",
    symbol: "EXM",
    image: "/brand/rwabit-mark.svg",
    mode: "exchange",
    low,
    high,
    spread: "1",
    difference: "1",
    volume: "16000",
    depth: "150",
    since: at,
    seen: at,
    closed: null,
    partial: false,
  };
  const asset = {
    id: "example",
    name: "Example stock",
    symbol: "EXM",
    image: "/brand/rwabit-mark.svg",
    price: "100",
    volume: null,
    cap: null,
    change: null,
    source: at,
    tokens: [
      {
        id: "sample-token",
        mint,
        symbol: "EXM",
        issuer: "test-issuer",
        issuerName: "Test issuer",
      },
    ],
    venues: 2,
    spread: "1",
    scanned: at,
    partial: false,
    markets: [low, high],
  };
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.replace("/api/", ""),
      params = url.searchParams;
    let data: unknown;
    if (path === "overview")
      data = {
        stocks: 1,
        venues: 3,
        opportunities: 1,
        highest: "1",
        asOf: at,
        scanned: 1,
        partial: 0,
      };
    else if (path === "quotes") data = [{ id: "usd-coin", symbol: "USDC" }];
    else if (path === "venues")
      data = [
        { id: "alpha", name: "Alpha", kind: "CEX" },
        { id: "beta", name: "Beta", kind: "CEX" },
        { id: "delta", name: "Delta", kind: "DEX" },
      ];
    else if (path === "opportunities") {
      const items =
        params.get("mode") === "exchange" &&
        !params.get("exclude")?.includes("alpha") &&
        !params.get("groups")?.includes("CEX") &&
        (!params.get("q") ||
          "example stock".includes(params.get("q")!.toLowerCase()))
          ? [p]
          : [];
      data = {
        items,
        total: items.length,
        page: 1,
        pageSize: 25,
        ...(params.get("mode") === "tradfi"
          ? { summary: { enabled: false } }
          : {}),
      };
    } else if (path === "opportunities/fixture") data = p;
    else if (path === "opportunities/fixture/history")
      data = {
        points: [
          { time: Date.now() - 120000, low: 100, high: 101, spread: 1 },
          { time: Date.now() - 60000, low: null, high: null, spread: null },
        ],
        resolution: 15,
      };
    else if (path === "assets")
      data = { items: [asset], total: 1, page: 1, pageSize: 25 };
    else if (path === "assets/example") data = asset;
    else if (path === "assets/example/history") data = { prices: [] };
    else if (path === "watchlist")
      data = {
        items: [
          {
            id: p.id,
            label: "Example stock · Alpha → Delta",
            status: "Observed",
          },
        ],
      };
    else if (path === "portfolio")
      data = {
        items: [
          {
            asset: "example",
            token: asset.tokens[0],
            quantity: "2",
            value: "202",
            high,
          },
        ],
      };
    else
      return route.fulfill({
        status: 404,
        json: { error: "Unavailable or expired" },
      });
    return route.fulfill({ json: data });
  });
}
test.beforeEach(async ({ page }) => fixture(page));
for (const width of [1440, 1024, 390])
  test("Responsive scanner and themes at " + width, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(
      page.getByRole("columnheader", { name: "Pair / Route" }),
    ).toBeVisible();
    const sources = page.locator("main .marketAttribution");
    await expect(sources).toBeVisible();
    await expect(
      sources.getByRole("link", { name: "Powered by CoinGecko API" }),
    ).toHaveAttribute("href", "https://www.coingecko.com/en/api/");
    await expect(
      sources.getByRole("link", {
        name: "On-chain data provided by GeckoTerminal",
      }),
    ).toHaveAttribute("href", "https://www.geckoterminal.com/");
    await expect(sources).not.toContainText("Alpaca");
    await expect(
      page.getByRole("link", { name: "Details for EXM" }),
    ).toBeAttached();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(sources).toBeVisible();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Cross-Issuer" }).click();
    await expect(page.getByText("Raw prices · unnormalized")).toBeVisible();
    await page.getByRole("button", { name: "TradFi vs DeFi" }).click();
    await expect(
      page.getByText(/Stock reference feed unavailable/i).first(),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
test("hierarchical filters, reset, columns and search", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.locator(".venueDisclosure summary").click();
  await page.getByRole("button", { name: "Expand CEX", exact: true }).click();
  await page.getByLabel("Alpha", { exact: true }).uncheck();
  await expect(page.getByLabel("CEX", { exact: true })).toHaveJSProperty(
    "indeterminate",
    true,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByText("No matching discrepancies")).toBeVisible();
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await page.getByLabel("2% depth", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("columnheader", { name: "2% depth" }),
  ).toHaveCount(0);
  await page.getByLabel("Search scanner").fill("unmatched");
  await expect(page.getByText("No matching discrepancies")).toBeVisible();
});
test("gate watch actions, revisit details and preserve expired links", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add to watchlist" }).click();
  await expect(
    page.getByRole("dialog", { name: "Connect a wallet" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Details for EXM" }).click();
  await expect(
    page.getByRole("heading", { name: "EXM price comparison" }),
  ).toBeVisible();
  await expect(page.getByLabel("Capital ($)")).toHaveCount(0);
  await page.getByRole("button", { name: "7D" }).click();
  await expect(
    page.getByRole("img", { name: "Observed spread history" }),
  ).toBeVisible();
  await page.goto("/opportunities/expired");
  await expect(page.getByText("Route unavailable or expired")).toBeVisible();
});
test("catalog and wallet-only portfolio", async ({ page }) => {
  await page.goto("/assets");
  await page.getByRole("link", { name: "EXM Example stock" }).click();
  await expect(
    page.getByRole("heading", { name: "Solana instruments" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Portfolio", exact: true }).click();
  await expect(page.getByText(/Connect a Solana wallet to view/)).toBeVisible();
  await page.getByRole("button", { name: "Connect wallet" }).last().click();
  await expect(page.getByLabel("Public address")).toHaveCount(0);
});

test("warns on a known low-volume leg and exposes quote and warning filters", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const warning = page.getByLabel("Low trading volume.", { exact: false });
  await expect(warning.first()).toBeVisible();
  await warning.first().focus();
  await expect(page.getByRole("tooltip").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Filters", exact: false })
    .first()
    .click();
  await page.getByLabel("Quote asset").selectOption("usd-coin");
  const read = page.waitForRequest(
    (r) =>
      r.url().includes("hideLow=true") && r.url().includes("quote=usd-coin"),
  );
  await page.getByLabel("Hide low-volume routes").check();
  await read;
  await page.goto("/opportunities/fixture");
  await expect(
    page.getByText("Low reported volume", { exact: true }).first(),
  ).toBeVisible();
});

test("pending coverage is explicit on the scanner and catalog and preserves saved links", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "rwabit.v1.stocks",
      JSON.stringify(["previously-saved"]),
    ),
  );
  await page.route("**/api/**", async (request) => {
    const kind = new URL(request.request().url()).pathname.split("/")[2];
    const data =
      kind === "quotes" || kind === "venues"
        ? []
        : kind === "overview"
          ? {
              coverage: "pending",
              stocks: null,
              venues: null,
              highest: null,
              opportunities: null,
              asOf: null,
              scanned: null,
              partial: null,
            }
          : { coverage: "pending", items: [], total: 0, page: 1, pageSize: 25 };
    await request.fulfill({
      json: data,
      headers: { "X-RWAbit-Coverage": "pending" },
    });
  });
  await page.goto("/");
  await expect(
    page
      .getByText("Awaiting verified market coverage", { exact: true })
      .first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View stale observations" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Assets", exact: true }).click();
  await expect(
    page
      .locator("strong")
      .filter({ hasText: "Awaiting verified market coverage" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Watchlist", exact: true }).click();
  await expect(
    page.getByText(/Connect a Solana wallet to access/),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("rwabit.v1.stocks")),
  ).toContain("previously-saved");
});

test("persisted route priorities color individual routes in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/opportunities?**", async (route) => {
    const legs = {
      id: "leg",
      coin: "fixture",
      mint,
      asset: "fixture",
      issuer: "fixture",
      symbol: "TEST",
      kind: "CEX",
      quote: "USDC",
      price: "100",
      volume: "5000",
      up: "10000",
      down: "10000",
      at: new Date().toISOString(),
      observed: new Date().toISOString(),
      interval: 120,
      flag: false,
    };
    const items = [
      ["Second example", "WARM", "3.5"],
      ["First example", "HOT", "1.8"],
      ["Third example", "COLD", "1.1"],
      ["First example", "COLD", "0.3"],
    ].map(([name, tier, spread], i) => ({
      id: "fixture-" + i,
      asset: name,
      symbol: ["WME", "HTE", "CDE", "HTE"][i],
      name: name + " · Test fixture",
      routeTier: tier,
      assetTier: "HOT",
      nextDueAt: new Date(Date.now() + 60000).toISOString(),
      spread,
      mode: "exchange",
      low: { ...legs, name: "Example A", venue: "alpha" },
      high: {
        ...legs,
        name: "Example " + (i + 2),
        venue: "other-" + i,
        price: String(100 + Number(spread)),
      },
      volume: "5000",
      depth: "10000",
      since: legs.at,
      seen: legs.at,
    }));
    await route.fulfill({ json: { items, total: 4, page: 1, pageSize: 25 } });
  });
  await page.goto("/");
  const rows = page.locator(".scannerTable tbody tr"),
    hot = rows.filter({ has: page.getByRole("img", { name: "HOT priority" }) });
  await expect(hot).toHaveCount(1);
  await expect(rows.locator("text=WARM priority")).toHaveCount(1);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark")
      await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await page.mouse.move(1, 1);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(rows.nth(0)).toHaveCSS(
      "background-color",
      theme === "light" ? "rgb(255, 241, 230)" : "rgb(86, 54, 25)",
    );
    await expect(rows.nth(1)).toHaveCSS(
      "background-color",
      theme === "light" ? "rgb(251, 226, 228)" : "rgb(97, 43, 53)",
    );
    const styles = await rows.evaluateAll((rs) =>
      rs.map((r) => ({
        tier: r.getAttribute("data-tier"),
        bg: getComputedStyle(r).backgroundColor,
        outline: getComputedStyle(r).outlineStyle,
        height: r.getBoundingClientRect().height,
      })),
    );
    expect(styles.map((s) => s.tier)).toEqual(["WARM", "HOT", null, null]);
    expect(new Set(styles.map((s) => s.bg)).size).toBe(3);
    expect(new Set(styles.map((s) => s.height)).size).toBe(1);
    expect(styles[0].outline).toBe("solid");
    expect(styles[1].outline).toBe("solid");
    await page.locator(".scannerTable").screenshot({
      path: "test-results/v02-route-priorities-" + theme + ".png",
    });
    await rows.nth(1).hover();
    await expect(rows.nth(1)).not.toHaveCSS("background-color", styles[1].bg);
  }
});
for (const size of [25, 50, 100])
  test("footer bounds with " + size + " routes", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.route("**/api/opportunities?**", async (r) => {
      const at = new Date().toISOString(),
        leg = {
          asset: "sample",
          mint,
          coin: "sample-token",
          issuer: "test",
          symbol: "EXM",
          venue: "alpha",
          name: "Example venue",
          kind: "CEX",
          quote: "USDC",
          price: "100",
          volume: "3000",
          at,
          observed: at,
          interval: 60,
          url: null,
          logo: null,
        };
      const items = Array.from({ length: size }, (_, i) => ({
        id: "test-" + i,
        tier: i === size - 1 ? "WARM" : "COLD",
        routeTier: i === size - 1 ? "WARM" : "COLD",
        asset: "test",
        symbol: "TEST",
        name: "Layout fixture",
        image: null,
        mode: "exchange",
        low: leg,
        high: { ...leg, venue: "beta" },
        spread: "1",
        volume: "3000",
        depth: null,
        since: at,
        seen: at,
        partial: false,
      }));
      await r.fulfill({
        json: { items, total: size, page: 1, pageSize: size },
      });
    });
    await page.goto("/");
    await expect(page.locator(".scannerTable tbody tr")).toHaveCount(size);
    const geometry = await page.evaluate(() => {
      const footer = document.querySelector("footer")!.getBoundingClientRect();
      return {
        extra:
          document.documentElement.scrollHeight -
          Math.max(innerHeight, footer.bottom + scrollY),
        overflow: [...document.querySelectorAll("body *")]
          .filter(
            (el) =>
              el.getBoundingClientRect().top > footer.bottom &&
              el.getBoundingClientRect().height > 0,
          )
          .slice(0, 5)
          .map((el) => el.tagName + "." + el.className),
      };
    });
    console.log("Footer geometry", size, geometry);
    expect(geometry.extra).toBeLessThanOrEqual(2);
  });

test("refreshes a route's priority without a reload and ticks deadlines without provider requests", async ({
  page,
}) => {
  let polls = 0,
    external = 0;
  page.on("request", (r) => {
    if (/coingecko\.com\/api\/v3/.test(r.url())) external++;
  });
  await page.clock.install();
  await page.route("**/api/opportunities?**", async (route) => {
    const at = new Date().toISOString(),
      leg = {
        asset: "poll",
        volume: null,
        mint,
        coin: "token",
        issuer: "fixture",
        symbol: "TEST",
        venue: "a",
        name: "Fixture",
        kind: "CEX",
        quote: "USDC",
        price: "100",
        at,
        observed: at,
        interval: 60,
      };
    const routeTier = ++polls === 1 ? "WARM" : "HOT";
    await route.fulfill({
      json: {
        items: [
          {
            id: "poll",
            name: "Polling fixture",
            asset: "poll",
            symbol: "TEST",
            mode: "exchange",
            low: leg,
            high: { ...leg, venue: "b" },
            routeTier,
            assetTier: "HOT",
            nextDueAt: new Date(Date.now() + 60000).toISOString(),
            spread: "1",
            since: at,
            seen: at,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
      },
    });
  });
  await page.goto("/");
  const row = page.locator(".scannerTable tbody tr");
  await expect(row).toHaveAttribute("data-tier", "WARM");
  const before = await row.locator("time").textContent();
  await page.clock.fastForward(3000);
  await expect(row.locator("time")).not.toHaveText(before!);
  expect(polls).toBe(1);
  await page.clock.fastForward(16000);
  await expect(row).toHaveAttribute("data-tier", "HOT");
  expect(external).toBe(0);
});

test("compact scanner controls preserve order and visibility in both themes", async ({
  page,
}) => {
  for (const theme of ["light", "dark"]) {
    await page.goto("/");
    await page.evaluate((value) => {
      localStorage.setItem("rwabit.v1.theme", JSON.stringify(value));
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.getByRole("button", { name: /Filters/ }).click();
    await expect(page.getByLabel("Search venues")).toBeHidden();
    await expect(page.getByText("Watchlist only", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Estimated net assumptions", { exact: true }),
    ).toHaveCount(0);
    await page.screenshot({
      animations: "disabled",
      path: "test-results/v021-filters-" + theme + ".png",
    });
    await page.locator(".venueDisclosure summary").click();
    await page.getByRole("button", { name: "Expand CEX", exact: true }).click();
    await expect(page.getByLabel("Alpha", { exact: true })).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: "test-results/v021-venues-" + theme + ".png",
    });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    await expect(page.locator(".overlay")).toHaveCount(0);
    await page.getByRole("button", { name: "Reset columns" }).click();
    await page
      .getByRole("button", { name: "Move Next update earlier" })
      .click();
    await page.getByLabel("2% depth", { exact: true }).uncheck();
    await page.screenshot({
      animations: "disabled",
      path: "test-results/v021-columns-" + theme + ".png",
    });
    await page.keyboard.press("Escape");
    await page.reload();
    await expect
      .poll(async () => {
        const headings = await page.getByRole("columnheader").allTextContents();
        return headings.indexOf("Next update") < headings.indexOf("Priority");
      })
      .toBe(true);
    await expect(
      page.getByRole("columnheader", { name: "2% depth" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    await page.getByRole("button", { name: "Reset columns" }).click();
    await page.getByLabel("Search scanner").click();
    await expect(page.locator(".columnsPopover")).toHaveCount(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.screenshot({
    animations: "disabled",
    path: "test-results/v021-filters-mobile.png",
  });
  expect(
    await page
      .locator(".dialog")
      .evaluate((node) => node.getBoundingClientRect().right),
  ).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await expect(page.locator(".dialog")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(page.locator(".columnsPopover")).toHaveCSS(
    "animation-name",
    "none",
  );
});

for (const width of [1440, 390])
  test(
    "detail navigation, logos and stable scrollbar gutter at " + width,
    async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      const edge = () =>
        page
          .locator("header .brand")
          .evaluate((e) => e.getBoundingClientRect().left);
      const initial = await edge();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark")
          await page
            .getByRole("button", { name: "Switch to dark theme" })
            .click();
        await page.getByRole("link", { name: "Details for EXM" }).click();
        await expect(page.locator(".detailStockIdentity img")).toHaveJSProperty(
          "complete",
          true,
        );
        await expect(
          page.getByRole("heading", { name: "EXM price comparison" }),
        ).toBeVisible();
        await page.getByRole("link", { name: "Back to scanner" }).click();
        await page.getByRole("link", { name: "Assets", exact: true }).click();
        await page.getByRole("link", { name: "EXM Example stock" }).click();
        await expect(page.locator(".detailStockIdentity img")).toHaveJSProperty(
          "complete",
          true,
        );
        await expect(
          page.getByRole("heading", { name: "Solana instruments" }),
        ).toBeVisible();
        expect(await edge()).toEqual(initial);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.getByRole("link", { name: "Stock catalog" }).click();
        await page
          .getByRole("link", { name: "Watchlist", exact: true })
          .click();
        await expect(
          page.getByText(/Connect a Solana wallet to access/),
        ).toBeVisible();
        expect(await edge()).toEqual(initial);
        await page.getByRole("link", { name: "Overview", exact: true }).click();
      }
      expect(errors).toEqual([]);
    },
  );
