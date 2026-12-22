import { defineConfig } from "@playwright/test";
import { newName, urlFor } from "../database.js";
import { WEB } from "./helpers.js";
/**
 * Browser tests on a new database that this run creates. Run: npm run test:browser (uses the installed Chrome).
 * Existing databases are never opened. TEST_SERVER_URL chooses the PostgreSQL server.
 * The tests start their own servers on their own ports and never reuse a running one: that could be the real app.
 */
process.env.BROWSER_RUN_NAME ??= newName("browser");
const API = "http://localhost:4100";
const env = { DATABASE_URL: urlFor(process.env.BROWSER_RUN_NAME), NODE_ENV: "test", APP_SECRET: "test-secret-test-secret-test-secret-0123", APP_URL: WEB, PORT: "4100", STORAGE_DIR: "storage/test", RUN_JOBS: "false", GOOGLE_EXPECTED_ACCOUNT: "" };
export default defineConfig({
  testDir: ".", testMatch: "*.spec.ts", workers: 1, fullyParallel: false, timeout: 60_000, expect: { timeout: 10_000 }, reporter: [["list"]], outputDir: "../../storage/test/browser",
  use: { baseURL: WEB, channel: "chrome", locale: "en-IN", timezoneId: "Asia/Kolkata", viewport: { width: 1360, height: 900 }, trace: "retain-on-failure" },
  webServer: [
    { command: "npx tsx tests/browser/fixture.ts && npx tsx backend/src/server.ts", cwd: "../..", url: `${API}/api/health`, env, timeout: 180_000, reuseExistingServer: false },
    { command: "npx next build && npx next start -p 3100", cwd: "../../frontend", url: `${WEB}/login`, timeout: 240_000, reuseExistingServer: false, env: { NODE_ENV: "production", API_URL: API, NEXT_DIST_DIR: ".next-test" } },
  ],
});
