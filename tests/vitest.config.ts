import { defineConfig } from "vitest/config";
import { newName, urlFor } from "./database.js";

process.env.TEST_RUN_NAME ??= newName("api");
export default defineConfig({
  test: { root: new URL(".", import.meta.url).pathname, include: ["**/*.test.ts"], globalSetup: ["./setup.ts"], fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000, env: {
    NODE_ENV: "test", DATABASE_URL: urlFor(process.env.TEST_RUN_NAME), APP_SECRET: "test-secret-test-secret-test-secret-0123", APP_URL: "http://localhost:3000", STORAGE_DIR: "storage/test", BACKUP_DIR: "storage/test-backups", RUN_JOBS: "false",
    GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "test", MICROSOFT_CLIENT_ID: "test", MICROSOFT_CLIENT_SECRET: "test", GOOGLE_EXPECTED_ACCOUNT: "",
  } },
});
