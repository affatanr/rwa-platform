import { defineConfig, chromium } from "@playwright/test";
const port = 3328;
export default defineConfig({
  testDir: "./tests/browser",
  workers: 2,
  timeout: 35000,
  use: {
    baseURL: "http://127.0.0.1:" + port,
    headless: true,
    launchOptions: {
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath(),
    },
  },
  webServer: {
    command: "npm start -- --hostname 127.0.0.1 --port " + port,
    url: "http://127.0.0.1:" + port,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: "postgresql://test@127.0.0.1:1/test",
      COINGECKO_PRO_API_KEY: "",
      INGEST_ENABLED: "false",
      TRADFI_ENABLED: "false",
    },
  },
});
