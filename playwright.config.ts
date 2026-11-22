import { defineConfig } from "@playwright/test";

// Browser E2E against a REAL production build (`next build` first) backed by an isolated local MariaDB:
//   E2E_MYSQL_URL=mysql://root:pw@127.0.0.1:3307/forher_e2e_test npx playwright test
// Never points at Supabase, Hostinger or any production system.
const PORT = 3110;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure", screenshot: "only-on-failure", locale: "en-US" },
  webServer: {
    command: `npx tsx scripts/e2e-prepare.ts && node node_modules/next/dist/bin/next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/shipping-rates`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { DATABASE_URL: process.env.E2E_MYSQL_URL ?? "", E2E_MYSQL_URL: process.env.E2E_MYSQL_URL ?? "", NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3110", DB_POOL_SIZE: "8", NODE_ENV: "production", META_CRON_SECRET: "e2e-cron-secret", META_CAPI_ACCESS_TOKEN: "", META_CAPI_TEST_EVENT_CODE: "", UPLOAD_DIR: "./.e2e-uploads" },
  },
});
