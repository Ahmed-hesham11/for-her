import { test, expect, USERS, PASSWORD, register, login, watch, clean, shot, saveState } from "./helpers";
test.describe.configure({ mode: "serial" });

test("C01 register 4 test accounts through the UI", async ({ page }) => {
  watch(page, "C01");
  for (const k of ["A", "B", "ADMIN", "SUPER"] as const) {
    await clean(page);
    await register(page, USERS[k].name, USERS[k].phone);
    await page.waitForURL((u) => !u.pathname.startsWith("/register"));
    const me = await (await page.request.get("/api/auth/me")).json();
    expect(me.user.full_name).toBe(USERS[k].name);
    if (k === "A") await shot(page, "01-after-register");
  }
});
test("C02 registration validation: bad phone, short password, mismatch, missing terms", async ({ page }) => {
  watch(page, "C02");
  await clean(page);
  const fill = async (n: string, ph: string, p1: string, p2: string, terms: boolean) => {
    await page.goto("/register");
    await page.getByPlaceholder("Your name").fill(n);
    await page.getByPlaceholder("01xxxxxxxxx").fill(ph);
    const p = page.getByPlaceholder("********");
    await p.nth(0).fill(p1);
    await p.nth(1).fill(p2);
    if (terms) await page.getByRole("checkbox").check();
    await page.locator("form button[type=submit]").click();
    await page.waitForTimeout(800);
  };
  await fill("x", "12345", PASSWORD, PASSWORD, true);
  expect(page.url()).toContain("/register");
  await shot(page, "02-register-bad-phone");
  await fill("x", "01099900009", "short", "short", true);
  expect(page.url()).toContain("/register");
  await fill("x", "01099900009", PASSWORD, PASSWORD + "x", true);
  expect(page.url()).toContain("/register");
  await fill("x", "01099900009", PASSWORD, PASSWORD, false);
  expect(page.url()).toContain("/register");
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.user).toBeFalsy();
});
test("C03 duplicate registration is rejected", async ({ page }) => {
  watch(page, "C03");
  await clean(page);
  await register(page, USERS.A.name + " dup", USERS.A.phone);
  await page.waitForTimeout(1200);
  expect(page.url()).toContain("/register");
  await expect(page.getByText(/already exists/i).first()).toBeVisible();
  await shot(page, "03-register-duplicate");
});
test("C04 invalid login attempts, then valid login and logout", async ({ page }) => {
  watch(page, "C04");
  await clean(page);
  await page.goto("/login");
  await page.getByPlaceholder("01xxxxxxxxx").fill(USERS.A.phone);
  await page.getByPlaceholder("********").fill("wrong-password-1");
  await page.locator("form button[type=submit]").click();
  await expect(page.getByText(/invalid|incorrect|wrong/i).first()).toBeVisible();
  expect(page.url()).toContain("/login");
  await shot(page, "04-login-invalid");
  await page.goto("/login");
  await page.getByPlaceholder("01xxxxxxxxx").fill("01099900099");
  await page.getByPlaceholder("********").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.getByText(/invalid|incorrect|wrong/i).first()).toBeVisible();
  await login(page, USERS.A.phone);
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.user.full_name).toBe(USERS.A.name);
  await page.goto("/account");
  await shot(page, "05-account");
  await page.request.post("/api/auth/logout");
  const me2 = await (await page.request.get("/api/auth/me")).json();
  expect(me2.user).toBeFalsy();
});
test("C05 session persistence across reload/new tab; cookie removal redirects to login", async ({ page, context }) => {
  watch(page, "C05");
  await login(page, USERS.A.phone);
  await page.reload();
  expect((await (await page.request.get("/api/auth/me")).json()).user).toBeTruthy();
  const tab2 = await context.newPage();
  await tab2.goto("/account");
  expect(tab2.url()).toContain("/account");
  await tab2.close();
  await clean(page);
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/checkout");
  await expect(page).toHaveURL(/\/login/);
  saveState({ accountsDone: true });
});
test("C06 access restrictions for anonymous and customer", async ({ page, request }) => {
  watch(page, "C06");
  await clean(page);
  // by design: anonymous GET of cart/wishlist returns an empty list; account is 401; every mutation is 401
  for (const u of ["/api/cart", "/api/wishlist"]) expect((await (await request.get(u)).json()).items).toEqual([]);
  expect((await request.get("/api/account")).status()).toBe(401);
  expect((await request.post("/api/cart", { data: { product_id: "x", quantity: 1 } })).status()).toBe(401);
  expect((await request.post("/api/wishlist", { data: { product_id: "x" } })).status()).toBe(401);
  expect((await request.patch("/api/account", { data: { full_name: "x" } })).status()).toBe(401);
  expect((await request.post("/api/orders", { data: {} })).status()).toBe(401);
  const up = await request.post("/api/admin/upload?folder=products&name=x.png", { data: "x", headers: { "content-type": "image/png" }, maxRedirects: 0 });
  expect([307, 401, 403]).toContain(up.status());
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login/);
  await login(page, USERS.A.phone);
  await page.goto("/admin");
  await expect(page).toHaveURL(/unauthorized/);
  await shot(page, "06-customer-admin-blocked");
  for (const p of ["/admin/products", "/admin/orders", "/admin/coupons", "/admin/users", "/admin/suppliers"]) {
    await page.goto(p);
    await expect(page, p).toHaveURL(/unauthorized|login/);
  }
});
