import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Guards the migration goal: the runtime application must not depend on Supabase any more.
const ROOT = join(__dirname, "..");

function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".git", "uploads"].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full);
  }
  return out;
}

describe("no Supabase runtime dependency", () => {
  test("package.json has no supabase packages", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const all = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    assert.deepEqual(all.filter((n) => /supabase/i.test(n)), []);
  });

  test("no runtime source file mentions or imports supabase", () => {
    const offenders: string[] = [];
    for (const dir of ["app", "lib", "components"]) {
      for (const file of walk(join(ROOT, dir))) if (/supabase/i.test(readFileSync(file, "utf8"))) offenders.push(file.replace(ROOT, ""));
    }
    for (const file of ["middleware.ts", "next.config.ts"]) if (/supabase/i.test(readFileSync(join(ROOT, file), "utf8"))) offenders.push(file);
    assert.deepEqual(offenders, []);
  });

  test("the old client modules are gone and no env var for Supabase is read", () => {
    assert.equal(existsSync(join(ROOT, "lib/supabase")), false);
    assert.equal(existsSync(join(ROOT, "lib/supabase-paging.ts")), false);
    const example = readFileSync(join(ROOT, ".env.example"), "utf8");
    assert.ok(!/SUPABASE/.test(example));
    assert.ok(/DATABASE_URL/.test(example));
  });

  test("the edge middleware does not import the database layer (mysql2 cannot run on the Edge runtime)", () => {
    const src = readFileSync(join(ROOT, "middleware.ts"), "utf8");
    assert.ok(!/from\s+"[^"]*(lib\/db|mysql2|lib\/auth\/session)"/.test(src));
  });

  test("every customer-owned query is scoped by the signed-in user (static IDOR guard)", () => {
    const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
    const cart = read("app/api/cart/route.ts");
    assert.ok(!/FROM cart_items WHERE id/.test(cart), "cart lines must never be addressed by id alone");
    for (const m of cart.matchAll(/(?:DELETE FROM|UPDATE) cart_items[^"`]*WHERE ([^"`]*)"/g)) assert.ok(/cart_id\s*=\s*\?/.test(m[1]), `cart write without cart_id scope: ${m[0]}`);
    const wish = read("app/api/wishlist/route.ts");
    assert.ok(/DELETE FROM wishlists WHERE user_id = \? AND product_id = \?/.test(wish));
    assert.ok(/FROM wishlists WHERE user_id = \?/.test(wish));
    assert.ok(/FROM orders WHERE id = \? AND user_id = \?/.test(read("app/orders/[id]/page.tsx")));
    assert.ok(/FROM orders WHERE user_id = \?/.test(read("app/orders/page.tsx")));
    assert.ok(/FROM profiles WHERE id = \?", \[user\.id\]/.test(read("app/api/account/route.ts")));
    assert.ok(/WHERE id = \?",\s*\n?\s*\[fullName, phone1, phone2 \|\| null, governorate, address, user\.id\]|\[fullName, phone1, phone2 \|\| null, governorate, address, user\.id\]/.test(read("app/api/account/route.ts")));
  });
});
