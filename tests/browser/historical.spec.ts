import { test, expect } from "@playwright/test";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import type { AssetRow, Pair } from "../../src/lib/model";
const source = ".local/audit/coverage-analysis.json";
test("capture reviewed historical scanner and asset catalog", async ({
  page,
}) => {
  test.skip(!existsSync(source), "Private historical audit export is optional");
  const { assets, pairs, report } = JSON.parse(
    readFileSync(source, "utf8"),
  ) as {
    assets: AssetRow[];
    pairs: Pair[];
    report: { stats: { listedSolana: number } };
  };
  const ordered = [...pairs].sort((a, b) => +b.spread - +a.spread);
  const venues = [
    ...new Map(
      pairs
        .flatMap((p) => [p.low, p.high])
        .map((l) => [l.venue, { id: l.venue, name: l.name, kind: l.kind }]),
    ).values(),
  ];
  const asOf = assets.reduce(
    (n, a) => (a.scanned && a.scanned > n ? a.scanned : n),
    "",
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url()),
      kind = u.pathname.slice(5);
    let data: unknown = {};
    if (kind === "overview")
      data = {
        stocks: report.stats.listedSolana,
        venues: venues.length,
        opportunities: 0,
        highest: null,
        asOf,
        scanned: 0,
        partial: 0,
      };
    if (kind === "venues") data = venues;
    if (kind === "quotes")
      data = [
        ...new Map(
          pairs.map((p) => [
            p.low.quoteId,
            { id: p.low.quoteId, symbol: p.low.quote },
          ]),
        ).values(),
      ];
    if (kind === "opportunities") {
      const rows = u.searchParams.get("status") === "stale" ? ordered : [];
      data = {
        items: rows.slice(0, 25),
        total: rows.length,
        page: 1,
        pageSize: 25,
      };
    }
    if (kind === "assets")
      data = {
        items: [...assets]
          .sort((a, b) => Number(b.cap) - Number(a.cap))
          .slice(0, 25),
        total: assets.length,
        page: 1,
        pageSize: 25,
      };
    await route.fulfill({ json: data });
  });
  // Images are optional upstream icons; offline replay must be reproducible.
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.goto("/");
  const label = async () =>
    page.addStyleTag({
      content:
        'body::before{content:"HISTORICAL REPLAY  ·  03 DEC 2026 UTC  ·  Offline export";display:block;text-align:center;background:#42260e;color:#fff2dc;font:600 12px system-ui;letter-spacing:.06em;padding:7px}',
    });
  await label();
  await page.getByRole("button", { name: "View stale observations" }).click();
  await expect(
    page.getByRole("link", { name: /Details for/ }).first(),
  ).toBeVisible();
  mkdirSync("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/scanner.png",
    animations: "disabled",
  });
  await page.goto("/assets");
  await label();
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("tbody tr").first()).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: "test-results/catalog.png",
    animations: "disabled",
  });
});
