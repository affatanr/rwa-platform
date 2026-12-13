import { test, expect } from "@playwright/test";
import { selectComparisons } from "../../src/lib/cross-issuer";
import { issuerHistory } from "../../src/lib/cross-history";
import { stock, time, market } from "../issuer-fixture";

for (const width of [1440, 970, 390])
  test(
    "Cross-Issuer scanner, filters, product history and quote isolation at " +
      width,
    async ({ page }, info) => {
      const external: string[] = [],
        errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.setViewportSize({ width, height: 950 });
      const base = Math.floor(time / 300000) * 300000 - 900000;
      const history = issuerHistory(
        stock.markets,
        [0, 1, 3].flatMap((i) =>
          stock.markets.map((m, j) => ({
            market: m.id,
            time: base + i * 300000 + 1000 * j,
            price: String(+m.nativePrice + i),
          })),
        ),
        300,
      );
      const detail = {
        ...stock,
        markets: [
          ...stock.markets,
          market(2, "98", {
            status: "Stale",
            id: "old",
            at: new Date(time - 1000000).toISOString(),
          }),
        ],
      };
      const scan = (p: URLSearchParams) =>
        selectComparisons(
          [detail],
          p,
          { page: 1, pageSize: 25, offset: 0 },
          time,
        );
      const usdt = { quoteId: "tether", quote: "USDT" } as const;
      const related = {
        ...detail,
        markets: [
          ...detail.markets,
          market(0, "99", { ...usdt, id: "x-usdt" }),
          market(1, "101", { ...usdt, id: "on-usdt" }),
        ],
      };
      let scoped = 0;
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname !== "127.0.0.1") {
          external.push(url.hostname);
          return route.abort();
        }
        if (!url.pathname.startsWith("/api/")) return route.continue();
        const p = url.searchParams;
        switch (url.pathname) {
          case "/api/venues":
            return route.fulfill({
              json: [
                { id: "alpha", kind: "CEX", name: "Alpha" },
                { id: "delta", kind: "DEX", name: "Delta" },
              ],
            });
          case "/api/quotes":
            return route.fulfill({
              json: [
                { id: "usd-coin", symbol: "USDC" },
                { id: "tether", symbol: "USDT" },
              ],
            });
          case "/api/assets/example":
            return route.fulfill({
              json: {
                ...detail,
                price: "101",
                source: new Date(time).toISOString(),
              },
            });
          case "/api/assets/example/history":
            return route.fulfill({ json: { prices: [] } });
          case "/api/opportunities":
            if (p.has("asset")) {
              if (p.get("mode") !== "issuer")
                return route.fulfill({ json: { items: [], total: 0 } });
              scoped++;
              return route.fulfill({
                json: selectComparisons(
                  [related],
                  p,
                  { page: 1, pageSize: 25, offset: 0 },
                  time,
                ),
              });
            }
            const results = scan(p);
            if (p.get("history") === "1") {
              for (const row of results.items) {
                row.trend = [1.1, 1.5, 2.94];
                row.sampledMs = 62000;
              }
            }
            return route.fulfill({ json: results });
          case "/api/cross-issuer/example":
            return route.fulfill({
              json: {
                ...detail,
                comparisons: scan(new URLSearchParams()).items,
              },
            });
          case "/api/cross-issuer/example/history":
            return route.fulfill({
              json:
                p.get("quote") === "usd-coin"
                  ? history
                  : { points: [], resolution: 300 },
            });
          default:
            external.push(url.pathname);
            return route.abort();
        }
      });
      await page.goto("/?mode=issuer");
      await expect(page.locator("tbody tr")).toHaveCount(1);
      await expect(page.locator(".metrics")).toContainText("2.94%");
      await expect(page.getByRole("note")).toContainText("not interchangeable");
      const fits = async () => {
        expect(
          await page
            .locator(".tableScroll")
            .evaluate(
              (el) =>
                (innerWidth < 900 || el.scrollWidth <= el.clientWidth) &&
                document.documentElement.scrollWidth <= innerWidth,
            ),
        ).toBe(true);
      };
      await fits();
      await expect(page.locator(".metrics")).toContainText("Active issuers");
      await expect(page.locator("tbody [data-column=issuerCount]")).toHaveText(
        "2/3",
      );
      await expect(page.locator("tbody [data-column=marketCount]")).toHaveText(
        "3",
      );
      await expect(page.getByText(/Comparability|Oldest trade/)).toHaveCount(0);
      await expect(
        page.getByRole("columnheader", { name: "Issuer comparison" }),
      ).toBeVisible();
      const discrepancy = page.getByRole("columnheader", {
        name: "Discrepancy",
      });
      await expect(discrepancy).toHaveAttribute("aria-sort", "descending");
      await discrepancy.getByRole("button").click();
      await expect(discrepancy).toHaveAttribute("aria-sort", "ascending");
      await expect(page.locator("tbody")).toContainText("102 USDC");
      await expect(page.getByText("Est. net")).toHaveCount(0);
      await expect(page.locator("tbody .leg")).toHaveCount(2);
      await page.screenshot({ path: info.outputPath("issuer-scanner.png") });
      await page.getByRole("button", { name: "Filters", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByText(
          /Market direction|Minimum active issuers|Maximum trade age|Watchlist only/,
        ),
      ).toHaveCount(0);
      await dialog.getByLabel("xStocks", { exact: true }).uncheck();
      await expect(page.getByText("No matching discrepancies")).toBeVisible();
      await dialog.getByLabel("xStocks", { exact: true }).check();
      await expect(page.locator("tbody")).toContainText("105 USDC");
      await dialog.getByLabel("Min. 2% depth ($)").fill("1");
      await expect(page.locator("tbody")).toContainText("100 USDC");
      await expect(page.locator("tbody")).not.toContainText("105 USDC");
      await dialog.getByLabel("Quote asset").selectOption("tether");
      await expect(page.getByText("No matching discrepancies")).toBeVisible();
      await dialog.getByRole("button", { name: "Reset filters" }).click();
      await dialog.locator(".venueDisclosure summary").click();
      await dialog.getByRole("button", { name: "Expand DEX" }).click();
      await dialog.getByLabel("Delta", { exact: true }).uncheck();
      await expect(page.locator("tbody")).not.toContainText("105 USDC");
      await dialog.getByRole("button", { name: "Reset filters" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Columns" }).click();
      await expect(
        page.getByRole("switch", {
          name: /^(Difference|Quote|Comparability)$/,
        }),
      ).toHaveCount(0);
      for (const name of [
        "Duration",
        "1h trend",
        "2% depth",
        "Priority",
        "Next update",
      ])
        await page.getByRole("switch", { name, exact: true }).check();
      await page.getByRole("button", { name: "Move Duration earlier" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Switch to dark theme" }).click();
      await page.reload();
      const table = page.locator(".issuerTable");
      await expect(table.locator("thead tr")).toHaveCount(1);
      await expect(table.locator("tbody tr")).toHaveCount(1);
      await expect(table.locator("thead th")).toHaveCount(14);
      await expect(table.locator("thead th").nth(5)).toHaveAttribute(
        "data-column",
        "sampled",
      );
      await expect(table.locator("tbody td")).toHaveCount(14);
      await expect(table.locator("td[data-column=priority]")).toHaveText(
        "WARM",
      );
      await expect(table.locator("td[data-column=trend] svg")).toBeVisible();
      expect(
        await table.evaluate((el: HTMLTableElement) => {
          const [heading, row] = el.rows;
          return Array.from(heading.cells).every((th, i) => {
            const cell = row.cells[i];
            return (
              th.dataset.column === cell.dataset.column &&
              th.offsetLeft === cell.offsetLeft &&
              th.offsetWidth === cell.offsetWidth
            );
          });
        }),
      ).toBe(true);
      await fits();
      await page.screenshot({
        path: info.outputPath("issuer-all.png"),
        fullPage: true,
      });
      await page.getByRole("link", { name: "Details for EXM" }).click();
      await expect(page).toHaveURL(/cross-issuer\/example\?quote=usd-coin/);
      await expect(page.locator(".crossDetail .notice")).toHaveCount(0);
      await expect(page.locator(".crossProduct")).toHaveCount(3);
      await expect(page.locator(".crossTrack")).toHaveCount(2);
      await expect(page.locator(".crossPriceScale")).toBeVisible();
      await expect(page.locator(".crossPriceScale span")).toHaveText([
        "100",
        "105",
      ]);
      await expect(page.locator(".crossSelectedPrice")).toHaveText([
        "High",
        "Low",
      ]);
      await expect(page.locator(".crossSegment")).toHaveCount(1);
      await expect(page.locator(".crossResult b")).toHaveText([
        "102 USDC",
        "105 USDC",
        "2.94%",
      ]);
      await expect(
        page.locator(".crossProduct").nth(1).locator(".crossMarker"),
      ).toHaveCount(1);
      await expect(page.locator(".crossProduct").first()).toHaveAttribute(
        "data-issuer",
        "xstocks-ecosystem",
      );
      await expect(page.locator(".crossProduct").last()).toHaveAttribute(
        "data-issuer",
        "securitize-ecosystem",
      );
      await expect(page.locator(".crossResult")).toContainText("2.94%");
      const observed = page.locator(".crossObserved");
      if (width >= 970)
        expect(
          await observed
            .locator(".tableScroll")
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      const prices = observed.locator("tbody td:nth-child(3)");
      await expect(prices).toHaveText([
        /^105 USDC/,
        /^102 USDC/,
        /^100 USDC/,
        /^98 USDC/,
      ]);
      await observed.getByRole("button", { name: /Reported price/ }).click();
      await expect(prices.first()).toContainText("98 USDC");
      await observed
        .locator("select")
        .first()
        .selectOption("xstocks-ecosystem");
      await expect(prices).toHaveCount(2);
      await observed.locator("select").last().selectOption("delta");
      await expect(prices).toHaveCount(1);
      await observed.locator("select").last().selectOption("");
      await observed.locator("select").first().selectOption("");
      await observed.getByRole("button", { name: /Reported price/ }).click();
      await expect(page.getByRole("link", { name: "Open market" })).toHaveCount(
        4,
      );
      await expect(page.locator("tbody")).toContainText("Stale");
      await expect(page.locator(".chartLegend span")).toHaveCount(2);
      await expect(page.locator(".chart canvas").first()).toBeVisible();
      await expect(
        page.getByRole("img", { name: "Observed spread history" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const legend = page.locator(".chartSeriesToggle").first();
      await legend.click();
      await expect(legend).toHaveAttribute("aria-pressed", "false");
      await legend.click();
      await expect(legend).toHaveAttribute("aria-pressed", "true");
      await page
        .locator(".chart")
        .first()
        .hover({ position: { x: 80, y: 80 } });
      await expect(page.locator(".chartTip").first()).toContainText("xStocks");
      await expect(page.locator(".chartTip").last()).toContainText("Ondo");
      await page.screenshot({
        path: info.outputPath("issuer-detail.png"),
        fullPage: true,
      });
      await expect(page.locator(".chartTip").first()).toContainText(
        /[A-Z][a-z]{2} \d{2}, \d{4}/,
      );
      await page.getByRole("button", { name: "7d", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "7d", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Switch to light theme" }).click();
      await expect(page.locator(".chart canvas").first()).toBeVisible();
      await page.getByRole("button", { name: "USDT", exact: true }).click();
      await expect(page.getByText("No verified USDT markets.")).toBeVisible();
      await expect(
        page.getByText("No stored trades in this interval."),
      ).toBeVisible();
      await page.goto("/assets/example");
      await page
        .getByRole("button", { name: "Cross-Issuer", exact: true })
        .click();
      const rows = page.locator(".relatedIssuer");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("Ondo");
      await expect(rows.first()).toContainText("105 USDC");
      await expect(rows.last()).toContainText("101 USDT");
      await expect(
        rows.last().getByRole("link", { name: /USDT discrepancy/ }),
      ).toHaveAttribute("href", "/cross-issuer/example?quote=tether");
      expect(scoped).toBe(1);
      expect(external).toEqual([]);
      expect(errors).toEqual([]);
    },
  );

test("issuer ranges sort by selected price, with a single dot for equal prices", async ({
  page,
}, info) => {
  const detail = {
    ...stock,
    markets: [
      market(0, "100"),
      market(0, "110", { id: "second-x", venue: "beta" }),
      market(1, "108"),
      market(1, "108.00", { id: "second-on", venue: "gamma" }),
    ],
  };
  const comparisons = selectComparisons(
    [detail],
    new URLSearchParams(),
    { page: 1, pageSize: 25, offset: 0 },
    time,
  ).items;
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/history?")
        ? { points: [], resolution: 300 }
        : { ...detail, comparisons },
    }),
  );
  await page.goto("/cross-issuer/example?quote=usd-coin");
  const first = page.locator(".crossProduct").first();
  await expect(first).toHaveAttribute("data-issuer", "ondo-tokenized-assets");
  await expect(first.locator(".crossSegment")).toHaveCount(0);
  await expect(first.locator(".crossMarker")).toHaveText("High");
  await expect(first.locator(".crossMarker")).toHaveAttribute(
    "title",
    "108 USDC",
  );
  await expect(page.locator(".crossResult b")).toHaveText([
    "100 USDC",
    "108 USDC",
    "8%",
  ]);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const section = page.locator(".crossDetail > .panel").first();
    expect(
      await section.evaluate((el) => {
        const [a, b] = Array.from(el.querySelectorAll(".crossTrack"), (track) =>
          track.getBoundingClientRect(),
        );
        const labelsFit = Array.from(
          el.querySelectorAll(".crossSelectedPrice > span"),
        ).every((label) => {
          const bounds = label.getBoundingClientRect();
          const row = label.closest(".crossProduct")!.getBoundingClientRect();
          return bounds.bottom <= row.bottom && bounds.width > bounds.height;
        });
        return (
          labelsFit &&
          el.scrollWidth <= el.clientWidth &&
          a.left === b.left &&
          a.width === b.width
        );
      }),
    ).toBe(true);
    await section.screenshot({
      path: info.outputPath("ranges-" + width + ".png"),
    });
  }
});
