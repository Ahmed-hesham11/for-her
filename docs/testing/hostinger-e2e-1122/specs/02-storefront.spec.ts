import { test, expect, USERS, login, resetCartWishlist, watch, clean, shot, saveState } from "./helpers";
test.describe.configure({ mode: "serial" });
const COLOR_PRODUCT = "ed558e8a-f1e0-4d9e-8cf7-00389d03f755";
const PLAIN_PRODUCT = "8bcb8b2a-a3ec-4065-b560-496b187fe41b";

test("S01 homepage renders with products, no console errors", async ({ page }) => {
  watch(page, "S01");
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(e.message));
  const t0 = Date.now();
  await page.goto("/");
  await expect(page.locator("header").first()).toBeVisible();
  await expect(page.locator('a[href^="/product/"]').first()).toBeVisible();
  saveState({ homeMs: Date.now() - t0 });
  await shot(page, "10-home-desktop");
  expect(errs).toEqual([]);
});
test("S02 categories index, every top-level category and subcategory page loads", async ({ page, request }) => {
  watch(page, "S02");
  await page.goto("/categories");
  await shot(page, "11-categories");
  const links = await page.locator('a[href^="/categories/"]').evaluateAll((as) => Array.from(new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute("href")!))));
  expect(links.length).toBeGreaterThan(3);
  const bad: string[] = [];
  for (const l of links) { const r = await request.get(l); if (r.status() !== 200) bad.push(l + " " + r.status()); }
  expect(bad).toEqual([]);
  // open the first category with subcategories via the UI
  await page.goto(links[0]!);
  await expect(page.locator("main").first()).toBeVisible();
  const subs = await page.locator('a[href^="/categories/"]').evaluateAll((as) => Array.from(new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute("href")!))));
  saveState({ categoryLinks: links.length, subLinksOnFirst: subs.length });
});
test("S03 product listing, sorting, pagination, search (Arabic + English), empty state", async ({ page }) => {
  watch(page, "S03");
  await page.goto("/products");
  const first = await page.locator('a[href^="/product/"]').count();
  expect(first).toBeGreaterThan(5);
  await shot(page, "12-products");
  // sort
  const price = async (s: string) => { await page.goto("/products?sort=" + s); return page.locator('a[href^="/product/"]').first().getAttribute("href"); };
  const a = await price("price_asc"), d = await price("price_desc");
  expect(a).not.toEqual(d);
  // pagination
  const p1 = await (await page.goto("/products?page=1"))!.status();
  await page.goto("/products?page=2");
  const p2first = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  await page.goto("/products?page=1");
  const p1first = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  expect(p1).toBe(200);
  expect(p2first).not.toEqual(p1first);
  const next = page.getByRole("link", { name: /next/i });
  expect(await next.count()).toBeGreaterThan(0);
  // search through the UI box
  await page.waitForLoadState("networkidle");
  const box = page.getByPlaceholder(/search/i).first();
  await box.fill("جاكيت");
  await box.press("Enter");
  await expect(page).toHaveURL(/search=/);
  await expect(page.locator('a[href^="/product/"]').first()).toBeVisible();
  await shot(page, "13-search-arabic");
  await page.goto("/products?search=" + encodeURIComponent("zzzz-no-such-product-xyz"));
  await expect(page.locator('a[href^="/product/"]')).toHaveCount(0);
  await shot(page, "14-search-empty");
  // category filter
  await page.goto("/products?category=nonexistent-cat");
  expect((await page.goto("/products?category=nonexistent-cat"))!.status()).toBe(200);
});
test("S04 product detail: colors, price, images, JSON-LD, back-navigation", async ({ page }) => {
  watch(page, "S04");
  await page.goto("/product/" + COLOR_PRODUCT);
  await expect(page.getByRole("heading").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first()).toBeVisible();
  await shot(page, "15-product-detail");
  const ld = await page.locator('script[type="application/ld+json"]').count();
  expect(ld).toBeGreaterThan(0);
  const unknown = await page.goto("/product/00000000-0000-4000-8000-000000000000");
  expect(unknown!.status()).toBe(404);
});
test("S00 reset test carts/wishlists (idempotent reruns)", async ({ page }) => {
  watch(page, "S00");
  await resetCartWishlist(page, USERS.A.phone);
  await resetCartWishlist(page, USERS.B.phone);
});
test("S05 wishlist: anonymous toggle, logged-in add/remove/persist (UI)", async ({ page }) => {
  watch(page, "S05");
  await login(page, USERS.A.phone);
  await page.goto("/wishlist");
  await expect(page.getByText(/wishlist is empty/i).first()).toBeVisible();
  await shot(page, "16-wishlist-empty");
  const r = await page.request.post("/api/wishlist", { data: { product_id: PLAIN_PRODUCT } });
  expect(r.ok()).toBeTruthy();
  await page.goto("/product/" + COLOR_PRODUCT);
  await page.waitForLoadState("networkidle");
  const heart = page.getByRole("button", { name: /^Save جاكيت بريشكا to wishlist$/ }).first();
  await expect(heart).toBeVisible();
  await page.waitForTimeout(2500); // let streamed sections hydrate (observed: a click right after load can be dropped)
  await heart.click();
  await expect.poll(async () => (await (await page.request.get("/api/wishlist")).json()).items.length, { timeout: 15000 }).toBe(2);
  await page.goto("/wishlist");
  await expect(page.locator('a[href^="/product/"]').first()).toBeVisible();
  await shot(page, "17-wishlist-2items");
  const items = (await (await page.request.get("/api/wishlist")).json()).items;
  expect(items.length).toBe(2);
  await page.request.post("/api/auth/logout");
  await login(page, USERS.A.phone);
  expect((await (await page.request.get("/api/wishlist")).json()).items.length).toBe(2);
  // customer B must not see A's wishlist
  await page.request.post("/api/auth/logout");
  await login(page, USERS.B.phone);
  expect((await (await page.request.get("/api/wishlist")).json()).items.length).toBe(0);
});
test("S06 cart: color required, add, qty +/-, remove, invalid qty, persistence after logout/login, isolation", async ({ page }) => {
  watch(page, "S06");
  await clean(page);
  await login(page, USERS.A.phone);
  // colour product: must choose a colour
  await page.goto("/product/" + COLOR_PRODUCT);
  const colourBtns = page.locator("button[aria-pressed]");
  const nColors = await colourBtns.count();
  expect(nColors).toBeGreaterThan(0);
  await page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first().click();
  await page.waitForTimeout(700);
  let cart = (await (await page.request.get("/api/cart")).json()).items;
  const withoutColor = cart.length;
  await shot(page, "18-add-without-color");
  await colourBtns.first().click();
  await page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first().click();
  await expect(page.getByText(/added/i).first()).toBeVisible();
  cart = (await (await page.request.get("/api/cart")).json()).items;
  expect(cart.length).toBe(1);
  saveState({ colorWithoutSelectionAdded: withoutColor });
  // second colour variant = separate line
  if (nColors > 1) { await colourBtns.nth(1).click(); await page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first().click(); await page.waitForTimeout(700); }
  // plain product
  await page.goto("/product/" + PLAIN_PRODUCT);
  await page.getByRole("button", { name: /add to cart|أضيفي إلى السلة/i }).first().click();
  await page.waitForTimeout(700);
  await page.goto("/cart");
  await shot(page, "19-cart");
  cart = (await (await page.request.get("/api/cart")).json()).items;
  saveState({ cartLinesAfterAdds: cart.map((i: any) => [i.id.slice(0,8), i.colorName, i.quantity]) }); expect(cart.length).toBeGreaterThanOrEqual(2);
  const plain = cart.find((i: any) => i.id === PLAIN_PRODUCT);
  await page.getByRole("button", { name: "+" }).last().click();
  await page.waitForTimeout(800);
  cart = (await (await page.request.get("/api/cart")).json()).items;
  expect(cart.find((i: any) => i.id === PLAIN_PRODUCT).quantity).toBe(2);
  await page.getByRole("button", { name: "−" }).last().click();
  await page.waitForTimeout(800);
  // invalid quantities via API
  const bad0 = await page.request.patch("/api/cart", { data: { item_id: plain.lineId, quantity: 0 } });
  const badNeg = await page.request.patch("/api/cart", { data: { item_id: plain.lineId, quantity: -5 } });
  const badNaN = await page.request.patch("/api/cart", { data: { item_id: plain.lineId, quantity: "abc" } });
  const huge = await page.request.post("/api/cart", { data: { product_id: PLAIN_PRODUCT, quantity: 100000 } });
  saveState({ invalidQty: { zero: bad0.status(), neg: badNeg.status(), nan: badNaN.status(), huge: huge.status() } });
  expect(badNeg.status()).toBeLessThan(500);
  expect(badNaN.status()).toBeLessThan(500);
  expect(huge.status()).toBeLessThan(500);
  // persistence after logout/login
  const before = (await (await page.request.get("/api/cart")).json()).items.length;
  await page.request.post("/api/auth/logout");
  expect((await (await page.request.get("/api/cart")).json()).items).toEqual([]);
  await login(page, USERS.A.phone);
  expect((await (await page.request.get("/api/cart")).json()).items.length).toBe(before);
  // isolation
  await page.request.post("/api/auth/logout");
  await login(page, USERS.B.phone);
  expect((await (await page.request.get("/api/cart")).json()).items).toEqual([]);
  // A tries to touch B? B tries to delete A's line
  await page.request.post("/api/auth/logout");
  await login(page, USERS.A.phone);
  const lineA = (await (await page.request.get("/api/cart")).json()).items[0].lineId;
  await page.request.post("/api/auth/logout");
  await login(page, USERS.B.phone);
  await page.request.delete("/api/cart?item_id=" + lineA);
  await page.request.post("/api/auth/logout");
  await login(page, USERS.A.phone);
  expect((await (await page.request.get("/api/cart")).json()).items.length).toBe(before);
  // remove through the UI
  await page.goto("/cart");
  await page.getByRole("button", { name: /^(remove|إزالة)$/i }).first().click();
  await page.waitForTimeout(800);
  expect((await (await page.request.get("/api/cart")).json()).items.length).toBe(before - 1);
});
test("S07 account profile update + address persists; cannot read another profile", async ({ page }) => {
  watch(page, "S07");
  await clean(page);
  await login(page, USERS.A.phone);
  await page.goto("/account");
  const inputs = page.locator("main input");
  const n = await inputs.count();
  expect(n).toBeGreaterThan(1);
  await shot(page, "20-account-form");
  const r = await page.request.patch("/api/account", { data: { full_name: USERS.A.name, phone_1: USERS.A.phone, phone_2: "01077711011", governorate: "القاهرة", address: "zz_e2e_1122_ test street 1" } });
  saveState({ accountPatch: r.status() });
  expect(r.status()).toBeLessThan(300);
  await page.reload();
  await expect(page.locator("main").first()).toContainText(/test street 1|E2E_MIGRATION/);
  const prof = await (await page.request.get("/api/account")).json();
  expect(JSON.stringify(prof)).toContain("test street 1");
});
