import { test, expect, type Page } from "@playwright/test";
const address = "So11111111111111111111111111111111111111112";
const alternate = "11111111111111111111111111111111";
const icon =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/GxkAAAAASUVORK5CYII=";
// Browser-only test wallet: exposes connect/events/disconnect, with no signing features.
export async function registerWalletFixture(page: Page) {
  await page.addInitScript(
    ({ address, alternate, icon }) => {
      const listeners = new Set<(args: unknown) => void>();
      let reject = false;
      const account = (value: string) => ({
        address: value,
        publicKey: new Uint8Array(32),
        chains: ["solana:mainnet"],
        features: [],
      });
      const wallet = {
        version: "1.0.0",
        name: "Test Solana Wallet",
        icon,
        chains: ["solana:mainnet"],
        accounts: [],
        features: {
          "standard:connect": {
            version: "1.0.0",
            connect: async () => {
              if (reject) throw Error("Fixture rejection");
              return { accounts: [account(address)] };
            },
          },
          "standard:disconnect": {
            version: "1.0.0",
            disconnect: async () => {},
          },
          "standard:events": {
            version: "1.0.0",
            on: (_event: string, callback: (args: unknown) => void) => {
              listeners.add(callback);
              return () => listeners.delete(callback);
            },
          },
        },
      };
      const register = ({
        register,
      }: {
        register: (...wallets: unknown[]) => void;
      }) => register(wallet);
      window.addEventListener("wallet-standard:app-ready", (event) =>
        register((event as CustomEvent).detail),
      );
      window.dispatchEvent(
        new CustomEvent("wallet-standard:register-wallet", {
          detail: register,
        }),
      );
      Object.assign(window, {
        walletFixture: {
          switchAccount: () =>
            listeners.forEach((callback) =>
              callback({ accounts: [account(alternate)] }),
            ),
          rejectConnection: () => {
            reject = true;
          },
        },
      });
      localStorage.setItem("rwabit.v1.stocks", JSON.stringify(["example"]));
      localStorage.setItem("rwabit.v1.routes", JSON.stringify(["saved-route"]));
    },
    { address, alternate, icon },
  );
}
async function mockReads(page: Page) {
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const at = new Date().toISOString();
    const high = {
      id: "test-market",
      asset: "example",
      mint: address,
      coin: "example",
      issuer: "test",
      symbol: "EXMx",
      venue: "test-exchange",
      name: "Test Exchange",
      kind: "DEX",
      quote: "USDC",
      price: "100",
      volume: "10000",
      up: null,
      down: null,
      at,
      fetched: at,
      observed: at,
      interval: 120,
      flag: false,
      url: null,
      logo: icon,
    };
    if (url.pathname === "/api/portfolio")
      return route.fulfill({
        json: {
          items:
            url.searchParams.get("address") === alternate
              ? []
              : [
                  {
                    asset: "example",
                    assetName: "Example Stock",
                    assetSymbol: "EXM",
                    assetImage: icon,
                    token: {
                      id: "example-token",
                      mint: address,
                      issuer: "test",
                      issuerName: "Test Issuer",
                      symbol: "EXMx",
                    },
                    quantity: "0.1",
                    value: "10",
                    high,
                  },
                  {
                    asset: "other",
                    assetName: "Other Stock",
                    assetSymbol: "OTH",
                    assetImage: icon,
                    token: {
                      id: "other-token",
                      mint: alternate,
                      issuer: "test",
                      issuerName: "Test Issuer",
                      symbol: "OTHx",
                    },
                    quantity: "0.2",
                    value: "20",
                    high: { ...high, price: "100" },
                  },
                  {
                    asset: "unpriced",
                    assetName: "Unpriced Stock",
                    assetSymbol: "UNP",
                    assetImage: null,
                    token: {
                      id: "unpriced",
                      mint: "unpriced-fixture-mint",
                      issuer: "test",
                      issuerName: "Test Issuer",
                      symbol: "UNPx",
                    },
                    quantity: "1",
                    value: null,
                    high: null,
                  },
                ],
        },
      });
    if (url.pathname === "/api/watchlist")
      return route.fulfill({
        json: {
          items: [
            {
              id:
                url.searchParams.get("kind") === "routes"
                  ? "saved-route"
                  : "example",
              asset: "example",
              symbol: "EXM",
              name: "Example Stock",
              image: icon,
              status:
                url.searchParams.get("kind") === "routes"
                  ? "Inactive"
                  : "Current",
              at,
              low: high,
              high:
                url.searchParams.get("kind") === "routes"
                  ? {
                      ...high,
                      id: "second",
                      name: "Second Exchange",
                      price: "101",
                    }
                  : null,
              spread: "1",
              trend: [100, null, 101],
            },
          ],
        },
      });
    return route.fulfill({ json: {} });
  });
}
async function connect(page: Page) {
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Test Solana Wallet/ }).click();
  await expect(
    page.getByRole("button", { name: "Open wallet account" }),
  ).toBeVisible();
}
for (const theme of ["light", "dark"]) {
  for (const width of [1440, 390]) {
    test(`wallet, allocation and saved tables ${theme} ${width}`, async ({
      page,
    }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (e) => {
        if (e.type() === "error") errors.push(e.text());
      });
      await page.setViewportSize({ width, height: 900 });
      await registerWalletFixture(page);
      await mockReads(page);
      await page.goto("/portfolio");
      if (theme === "dark")
        await page
          .getByRole("button", { name: "Switch to dark theme" })
          .click();
      await connect(page);
      await expect(page.getByText("Indicative portfolio value")).toBeVisible();
      await expect(
        page.getByText("$30.00", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("main").getByText(address, { exact: true }),
      ).toHaveCount(0);
      await expect(
        page
          .getByRole("main")
          .getByRole("button", { name: "Disconnect", exact: true }),
      ).toHaveCount(0);
      const segment = page.getByRole("button", { name: /EXM: 33.3%,/ });
      await segment.focus();
      await page.keyboard.press("Enter");
      await expect(segment).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.getByRole("columnheader", { name: "Highest price on" }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBeTruthy();
      await page.screenshot({
        path: testInfo.outputPath(`portfolio-${theme}-${width}.png`),
        fullPage: true,
      });
      await page.getByRole("button", { name: "Open wallet account" }).click();
      await expect(
        page.getByRole("dialog", { name: "Your account" }),
      ).toBeVisible();
      await expect(page.getByText(address, { exact: true })).toBeVisible();
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("button", { name: "Copy address" }).click();
      await expect(
        page.getByRole("button", { name: "Copied", exact: true }),
      ).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        address,
      );
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("link", { name: "Watchlist", exact: true }).click();
      await expect(page.getByRole("table")).toBeVisible();
      await expect(
        page.getByRole("link", { name: "View EXM stock details" }),
      ).toHaveAttribute("href", "/assets/example");
      await expect(
        page.getByRole("img", { name: /One-hour price/ }),
      ).toBeVisible();
      await page.getByRole("button", { name: /Routes/ }).click();
      await expect(
        page.getByRole("columnheader", { name: "Gross spread" }),
      ).toBeVisible();
      await expect(
        page.getByText("Inactive", { exact: true }).last(),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`watchlist-${theme}-${width}.png`),
        fullPage: true,
      });
      await page.getByRole("button", { name: "Open wallet account" }).click();
      await page
        .getByRole("button", { name: "Disconnect", exact: true })
        .click();
      await expect(
        page
          .getByRole("button", { name: "Connect wallet", exact: true })
          .first(),
      ).toBeVisible();
      expect(
        await page.evaluate(() =>
          JSON.parse(localStorage.getItem("rwabit.v1.routes") || "[]"),
        ),
      ).toEqual(["saved-route"]);
      await expect(page.getByRole("table")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
}
test("account switches clear holdings and connection rejection is recoverable", async ({
  page,
}) => {
  await registerWalletFixture(page);
  await mockReads(page);
  await page.goto("/portfolio");
  await connect(page);
  await expect(page.getByText("Indicative portfolio value")).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { walletFixture: { switchAccount: () => void } }
    ).walletFixture.switchAccount(),
  );
  await expect(page.getByText("No recognized stock tokens")).toBeVisible();
  await expect(page.getByText("$30.00", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Open wallet account" }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.evaluate(() =>
    (
      window as unknown as { walletFixture: { rejectConnection: () => void } }
    ).walletFixture.rejectConnection(),
  );
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Test Solana Wallet/ }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Connection was not completed",
  );
  await expect(
    page.getByRole("button", { name: /Test Solana Wallet/ }),
  ).toBeEnabled();
  await expect(page.getByRole("textbox")).toHaveCount(0);
});

test("wallet picker has an actionable empty state without manual address entry", async ({
  page,
}) => {
  await mockReads(page);
  await page.goto("/portfolio");
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .first()
    .click();
  await expect(page.getByText("No supported wallet detected")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
