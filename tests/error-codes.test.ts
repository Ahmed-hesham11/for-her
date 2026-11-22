import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// The 41 business error codes raised by the live Supabase RPCs (extracted from pg_proc on 2026-11-20, see
// docs/migration/04-functions-triggers.md). Every one must still exist in the TypeScript port, except the four
// that belonged to code that was deliberately NOT ported (documented below).
const LIVE_CODES = [
  "ADMIN_ONLY", "AUTHENTICATION_REQUIRED", "CANNOT_CHANGE_OWN_ROLE", "CANNOT_MODIFY_SUPER_ADMIN", "COLOR_REQUIRED", "COUPON_USAGE_LIMIT_REACHED",
  "CUSTOMER_NAME_REQUIRED", "CUSTOM_ITEM_NAME_REQUIRED", "DUPLICATE_COLOR_NAME", "DUPLICATE_SIZE_LABEL", "DUPLICATE_SUPPLIER", "EMPTY_CART", "EMPTY_ITEMS",
  "EXPIRED_COUPON", "INACTIVE_PRODUCT", "INVALID_COLOR", "INVALID_COLORS", "INVALID_COLOR_NAME", "INVALID_COUPON", "INVALID_CUSTOM_PRICE",
  "INVALID_GOVERNORATE", "INVALID_PAYMENT_METHOD", "INVALID_PRODUCT", "INVALID_PURCHASE_PRICE", "INVALID_QUANTITY", "INVALID_ROLE", "INVALID_SIZE",
  "INVALID_SIZES", "INVALID_SIZE_LABEL", "INVALID_STATUS", "INVALID_SUPPLIER", "INVALID_SUPPLIERS", "INVALID_UNIT_COST", "MINIMUM_ORDER_NOT_MET",
  "PHONE_REQUIRED", "PURCHASE_NOT_FOUND", "ROLE_CHANGE_FORBIDDEN", "SIZES_REQUIRED", "SIZE_REQUIRED", "SUPER_ADMIN_ONLY", "USER_NOT_FOUND",
];
const NOT_PORTED: Record<string, string> = {
  ADMIN_ONLY: "raised only when is_admin() is false, but the live is_admin() is `select true` (RLS-era stub) so it was unreachable; admin authorization is requireAdmin()/requireSuperAdmin() in the app",
  INVALID_STATUS: "admin_update_purchase_status (no caller anywhere in the app; legacy RPC)",
  PURCHASE_NOT_FOUND: "admin_update_purchase_status (same)",
  ROLE_CHANGE_FORBIDDEN: "trigger prevent_role_self_change — only fired when auth.uid() IS NOT NULL, which never happens with the service-role/custom-auth app",
};

function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("business error codes", () => {
  const root = join(__dirname, "..");
  const source = ["lib", "app"].flatMap((d) => walk(join(root, d))).map((f) => readFileSync(f, "utf8")).join("\n");

  test("exactly 41 live codes are tracked", () => {
    assert.equal(new Set(LIVE_CODES).size, 41);
  });

  test("every live code is raised by the TypeScript port (BusinessError) or is a documented non-ported legacy code", () => {
    const missing = LIVE_CODES.filter((c) => !new RegExp(`BusinessError\\("${c}"\\)`).test(source) && !(c in NOT_PORTED));
    assert.deepEqual(missing, []);
    assert.equal(Object.keys(NOT_PORTED).length, 4);
    for (const c of Object.keys(NOT_PORTED)) assert.ok(!new RegExp(`BusinessError\\("${c}"\\)`).test(source), `${c} unexpectedly ported — update the list`);
  });

  test("no replacement/invented codes (OUT_OF_STOCK, DUPLICATE_REQUEST, ...) are introduced", () => {
    const thrown = new Set([...source.matchAll(/new BusinessError\("([A-Z_]+)"\)/g)].map((m) => m[1]));
    const invented = [...thrown].filter((c) => !LIVE_CODES.includes(c));
    assert.deepEqual(invented, []);
  });
});
