import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./specs",
  testMatch: /.*\.spec\.ts/,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"], ["json", { outputFile: "results/report.json" }]],
  outputDir: "results/pw-output",
  use: { baseURL: "http://127.0.0.1:3211", locale: "en-US", trace: "off" },
});
