import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// `next start` loads .env.local from the project folder. If that file holds the REAL Meta CAPI token and the spawned
// test server does not override it with an empty value, every test/E2E order would be sent to Meta's production Pixel
// (this happened once: an E2E checkout was delivered as a real Purchase event). An explicitly empty variable wins over
// the file, so each server the tests start must set it.

test("every server the tests spawn blanks the real Meta token", () => {
  assert.match(readFileSync("tests/api-http.test.ts", "utf8"), /META_CAPI_ACCESS_TOKEN: ""/, "tests/api-http.test.ts spawn env");
  assert.match(readFileSync("tests/performance.test.ts", "utf8"), /META_CAPI_ACCESS_TOKEN: ""/, "tests/performance.test.ts spawn env");
  assert.match(readFileSync("playwright.config.ts", "utf8"), /META_CAPI_ACCESS_TOKEN: ""/, "playwright.config.ts webServer env");
  assert.match(readFileSync("scripts/run-all-checks.sh", "utf8"), /export META_CAPI_ACCESS_TOKEN=""/, "scripts/run-all-checks.sh");
});

test("no spawned test server is started without an explicit env block", () => {
  for (const file of ["tests/api-http.test.ts", "tests/performance.test.ts"]) {
    const src = readFileSync(file, "utf8");
    const spawns = src.match(/spawn\(process\.execPath, \[[^\]]*next[^\]]*\][^)]*\)/gs) ?? [];
    assert.ok(spawns.length >= 1, `${file}: expected a next spawn`);
    for (const s of spawns) assert.match(s, /env: \{/, `${file}: a spawned next server has no env block`);
  }
});
