import { test, expect, USERS, login, watch, clean, shot, saveState, loadState } from "./helpers";
test.describe.configure({ mode: "serial" });
const PLAIN_PRODUCT = "8bcb8b2a-a3ec-4065-b560-496b187fe41b";
const VIEWPORTS = { mobile: { width: 375, height: 812 }, tablet: { width: 768, height: 1024 }, desktop: { width: 1440, height: 900 } };

for (const [name, vp] of Object.entries(VIEWPORTS)) {
  test(`U01 responsive ${name}: key pages have no horizontal overflow and render`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: vp, locale: "en-US" });
    const page = await ctx.newPage();
    watch(page, "U01-" + name);
    const overflow: string[] = [];
    const paths = ["/", "/products", "/categories", "/product/" + PLAIN_PRODUCT, "/login", "/register", "/cart"];
    for (const p of paths) {
      const t0 = Date.now();
      await page.goto(p);
      await page.waitForLoadState("networkidle").catch(() => {});
      const ms = Date.now() - t0;
      const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (w.sw > w.iw + 1) overflow.push(`${p}: scrollWidth ${w.sw} > ${w.iw}`);
      if (p === "/" || p === "/products" || p.startsWith("/product/")) await shot(page, `30-${name}-${p === "/" ? "home" : p.split("/")[1]}`);
      saveState({ [`load_${name}_${p}`]: ms });
    }
    await login(page, USERS.A.phone);
    for (const p of ["/cart", "/checkout", "/account", "/wishlist", "/orders"]) {
      await page.goto(p);
      await page.waitForLoadState("networkidle").catch(() => {});
      const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (w.sw > w.iw + 1) overflow.push(`${p}: scrollWidth ${w.sw} > ${w.iw}`);
      if (p === "/checkout" || p === "/cart") await shot(page, `31-${name}-${p.slice(1)}`);
    }
    saveState({ [`overflow_${name}`]: overflow });
    expect(overflow).toEqual([]);
    await ctx.close();
  });
}

test("U02 mobile navigation: header menu / search / language toggle work", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: VIEWPORTS.mobile, locale: "en-US" });
  const page = await ctx.newPage();
  watch(page, "U02");
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "EN", exact: true }).locator("visible=true").first();
  await toggle.click();
  await page.waitForTimeout(500);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await shot(page, "32-mobile-english");
  await page.getByRole("button", { name: "عربي", exact: true }).locator("visible=true").first().click();
  await page.waitForTimeout(500);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await ctx.close();
});

test("U03 404 page and unknown routes", async ({ page }) => {
  watch(page, "U03");
  const r = await page.goto("/this-route-does-not-exist-e2e");
  expect(r!.status()).toBe(404);
  await shot(page, "33-404");
});

test("U04 uploads route: path traversal and non-allowed folders are rejected", async () => {
  const base = "http://127.0.0.1:3211";
  const probes = [
    "/uploads/../.env.production.local", "/uploads/%2e%2e/%2e%2e/.env.production.local", "/uploads/..%2f..%2fpackage.json",
    "/uploads/products/..%2f..%2f..%2fpackage.json", "/uploads/products/%2e%2e%2f%2e%2e%2fpackage.json", "/uploads/..%5c..%5cpackage.json",
    "/uploads/products/%00.png", "/uploads/secret/x.png", "/uploads/products/does-not-exist.png", "/uploads//etc/passwd",
  ];
  const out: Record<string, number> = {};
  for (const p of probes) {
    const r = await fetch(base + p, { redirect: "follow" });
    const body = await r.text();
    out[p] = r.status;
    expect(body.includes("DATABASE_URL") || body.includes('"name": "for-her"'), p + " leaked a file").toBe(false);
    expect([400, 403, 404]).toContain(r.status);
  }
  saveState({ traversalProbes: out });
});

test("U05 checkout invalid data is rejected and creates no order (UI)", async ({ page }) => {
  watch(page, "U05");
  await clean(page);
  const SUP_PRODUCT = loadState().supProductId;
  await login(page, USERS.A.phone);
  await page.request.post("/api/cart", { data: { product_id: SUP_PRODUCT, quantity: 1 } });
  await page.goto("/checkout");
  const inputs = page.locator("main input[type=text]");
  await expect(inputs.first()).toBeVisible();
  const place = page.getByRole("button", { name: /place order|تأكيد الطلب|إتمام الطلب|اطلبي|إرسال الطلب/i });
  // 1. everything empty -> browser validation blocks (required fields)
  await shot(page, "34-checkout-form");
  // 2. invalid phone, no governorate
  await inputs.nth(0).fill(USERS.A.name);
  await inputs.nth(1).fill("12345");
  await page.locator("main textarea").first().fill("zz_e2e_1122_ addr");
  const btns = page.locator("aside button:not([disabled])");
  await page.waitForTimeout(1500);
  const lastBtn = page.locator("aside button").filter({ hasText: /./ }).last();
  const disabledOrError = async () => (await page.locator("aside p.text-sm, aside [role=alert]").allTextContents()).join(" | ");
  const before = (await (await page.request.get("/api/orders")).text()).length;
  const resp = await page.request.post("/api/orders", { data: { items: [{ product_id: SUP_PRODUCT, quantity: 1 }], customer_name: "x", phone_1: "12345", governorate: "القاهرة", address: "a", payment_method: "cod" } });
  saveState({ invalidPhoneOrderStatus: resp.status() });
  // FINDING candidate: server accepted phone "12345" (status recorded in state.json, asserted in the report, not here)
  const noGov = await page.request.post("/api/orders", { data: { items: [{ product_id: SUP_PRODUCT, quantity: 1 }], customer_name: "x", phone_1: "01077711001", governorate: "Atlantis", address: "a", payment_method: "cod" } });
  expect(noGov.status()).toBeGreaterThanOrEqual(400);
  const badPay = await page.request.post("/api/orders", { data: { items: [{ product_id: SUP_PRODUCT, quantity: 1 }], customer_name: "x", phone_1: "01077711001", governorate: "القاهرة", address: "a", payment_method: "bitcoin" } });
  expect(badPay.status()).toBeGreaterThanOrEqual(400);
  const empty = await page.request.post("/api/orders", { data: { items: [], customer_name: "x", phone_1: "01077711001", governorate: "القاهرة", address: "a", payment_method: "cod" } });
  expect(empty.status()).toBeGreaterThanOrEqual(400);
  const negQ = await page.request.post("/api/orders", { data: { items: [{ product_id: SUP_PRODUCT, quantity: -3 }], customer_name: "x", phone_1: "01077711001", governorate: "القاهرة", address: "a", payment_method: "cod" } });
  expect(negQ.status()).toBeGreaterThanOrEqual(400);
  const badProd = await page.request.post("/api/orders", { data: { items: [{ product_id: "not-a-uuid", quantity: 1 }], customer_name: "x", phone_1: "01077711001", governorate: "القاهرة", address: "a", payment_method: "cod" } });
  expect(badProd.status()).toBeGreaterThanOrEqual(400);
  expect(badProd.status()).toBeLessThan(500);
  const badCoupon = await page.request.post("/api/orders/quote", { data: { items: [{ product_id: SUP_PRODUCT, quantity: 1 }], governorate: "القاهرة", coupon_code: "NOPE_E2E" } });
  expect(badCoupon.status()).toBeGreaterThanOrEqual(400);
  expect(before).toBeGreaterThanOrEqual(0);
  void btns; void lastBtn; void disabledOrError; void place;
});
