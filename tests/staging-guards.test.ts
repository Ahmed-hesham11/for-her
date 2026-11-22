import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("staging flag removes the real Meta pixel fallback", () => {
  const src = readFileSync("lib/meta-pixel.ts", "utf8");
  assert.match(src, /NEXT_PUBLIC_APP_ENV === "staging" \? ""/);
});

test("production Meta behavior remains fallback-only when staging env is absent", () => {
  const src = readFileSync("lib/meta-pixel.ts", "utf8");
  assert.match(src, /NEXT_PUBLIC_APP_ENV === "staging" \? "" : \(process\.env\.NEXT_PUBLIC_META_PIXEL_ID \?\? "1584150296802427"\)/);
});

test("read-only uploads guard covers upload route and file deletion", () => {
  assert.match(readFileSync("app/api/admin/upload/route.ts", "utf8"), /if \(UPLOADS_READ_ONLY\)/);
  assert.match(readFileSync("lib/admin/actions.ts", "utf8"), /!UPLOADS_READ_ONLY\) await unlink/);
});

test("local comparison script refuses non-loopback hosts", () => {
  const src = readFileSync("scripts/migration/compare-local-full.mjs", "utf8");
  assert.match(src, /127\.0\.0\.1/);
  assert.match(src, /REFUSED: target is not loopback/);
});
