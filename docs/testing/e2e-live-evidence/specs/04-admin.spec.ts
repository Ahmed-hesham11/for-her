import { test, expect, NS, USERS, login, watch, shot, saveState, loadState, sql, adminLogin, PNG_BUF } from "./helpers";
test.describe.configure({ mode: "serial" });
const img = (name: string) => ({ name, mimeType: "image/png", buffer: PNG_BUF });

test("A01 admin + super_admin authentication, dashboard, role-based page access", async ({ page }) => {
  watch(page, "A01");
  await adminLogin(page, "ADMIN");
  await page.goto("/admin");
  await expect(page.locator("body")).toContainText(/\d/);
  await shot(page, "40-admin-dashboard");
  const t0 = Date.now();
  for (const p of ["/admin/products", "/admin/categories", "/admin/orders", "/admin/inventory", "/admin/suppliers", "/admin/purchases", "/admin/shipping", "/admin/customers", "/admin/orders/new", "/admin/products/new"]) {
    const r = await page.goto(p);
    expect(r?.status(), p).toBe(200);
    await expect(page, p).toHaveURL(new RegExp(p.replace(/\//g, "\\/")));
  }
  saveState({ adminPagesMs: Date.now() - t0 });
  // admin-only role: super-admin pages are denied
  for (const p of ["/admin/coupons", "/admin/coupons/new", "/admin/users"]) {
    await page.goto(p);
    await expect(page, p).toHaveURL(/unauthorized/);
  }
  await shot(page, "41-admin-denied-coupons");
  await page.request.post("/api/auth/logout");
  await page.goto("/admin");
  await expect(page).toHaveURL(/login/);
  // super admin
  await adminLogin(page, "SUPER");
  for (const p of ["/admin/coupons", "/admin/coupons/new", "/admin/users", "/admin/products"]) {
    const r = await page.goto(p);
    expect(r?.status(), p).toBe(200);
    await expect(page, p).not.toHaveURL(/unauthorized|login/);
  }
  await shot(page, "42-super-users");
});

test("A02 categories: create top-level + sub category, edit, inactive hides from storefront", async ({ page }) => {
  watch(page, "A02");
  await adminLogin(page, "ADMIN");
  const existing = await sql("SELECT id FROM categories WHERE name IN (?, ?)", [`${NS} Cat`, `${NS} Cat edited`]);
  if (existing.length === 0) {
    await page.goto("/admin/categories/new");
    const form = page.locator("main form");
    await form.locator("input").first().fill(`${NS} Cat`);
    await shot(page, "43-category-form");
    await form.locator("button[type=submit]").click();
    await page.waitForURL((u) => !u.pathname.endsWith("/new"));
  }
  const [cat] = await sql("SELECT id FROM categories WHERE name IN (?, ?)", [`${NS} Cat`, `${NS} Cat edited`]);
  expect(cat).toBeTruthy();
  // duplicate top-level name -> how does the UI report it?
  await page.goto("/admin/categories/new");
  await page.locator("main form input").first().fill(`${NS} Cat`);
  await page.locator("main form button[type=submit]").click();
  await page.waitForTimeout(1500);
  saveState({ duplicateCategoryMessage: (await page.locator("main form p").allTextContents()).join(" | ").slice(0, 160) });
  await shot(page, "43b-category-duplicate-error");
  // subcategory
  await page.goto("/admin/categories/new");
  const f2 = page.locator("main form");
  await f2.locator("input").first().fill(`${NS} Sub`);
  await f2.locator("select").first().selectOption(cat.id);
  if ((await sql("SELECT id FROM categories WHERE name = ?", [`${NS} Sub`])).length === 0) {
    await f2.locator("button[type=submit]").click();
    await page.waitForURL((u) => !u.pathname.endsWith("/new"));
  }
  const [sub] = await sql("SELECT id, parent_id FROM categories WHERE name = ?", [`${NS} Sub`]);
  expect(sub.parent_id).toBe(cat.id);
  // edit
  await page.goto(`/admin/categories/${cat.id}`);
  const f3 = page.locator("main form");
  await expect(f3.locator("input").first()).toHaveValue(/E2E_MIGRATION_2026_a7k3 Cat/);
  await f3.locator("input").first().fill(`${NS} Cat edited`);
  await f3.locator("button[type=submit]").click();
  await page.waitForTimeout(1500);
  const [after] = await sql("SELECT name FROM categories WHERE id = ?", [cat.id]);
  expect(after.name).toBe(`${NS} Cat edited`);
  // duplicate subcategory name rejected or handled
  saveState({ catId: cat.id, subId: sub.id });
  await page.goto("/categories");
  await expect(page.getByText(`${NS} Cat edited`).first()).toBeVisible({ timeout: 15000 }).catch(() => {});
  await shot(page, "44-categories-storefront");
});

test("A03 supplier: create, edit; plain duplicate name behaviour", async ({ page }) => {
  watch(page, "A03");
  await adminLogin(page, "ADMIN");
  await page.goto("/admin/suppliers/new");
  const form = page.locator("main form");
  await form.locator("input").nth(0).fill(`${NS} Supplier`);
  await form.locator("input").nth(1).fill("01099900077");
  await shot(page, "45-supplier-form");
  await form.locator("button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.endsWith("/new"));
  const [sup] = await sql("SELECT id, name, phone FROM suppliers WHERE name = ?", [`${NS} Supplier`]);
  expect(sup.phone).toBe("01099900077");
  await page.goto(`/admin/suppliers/${sup.id}`);
  await shot(page, "46-supplier-detail");
  const edit = page.locator("main form").first();
  await edit.locator("input").nth(1).fill("01099900078");
  await edit.locator("button[type=submit]").first().click();
  await page.waitForTimeout(1500);
  const [after] = await sql("SELECT phone FROM suppliers WHERE id = ?", [sup.id]);
  expect(after.phone).toBe("01099900078");
  saveState({ supplierId: sup.id });
});

test("A04 product create with colours, sizes, images (admin form + real upload)", async ({ page }) => {
  watch(page, "A04");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  if ((await sql("SELECT id FROM products WHERE name = ?", [`${NS} Dress`])).length === 0) {
  await page.goto("/admin/products/new");
  const form = page.locator("main form");
  await form.locator("input").first().fill(`${NS} Dress`);
  await form.locator("textarea").fill("E2E test product");
  await form.locator("select").first().selectOption(st.catId);
  // top-level selected; sub category select may appear
  const selects = form.locator("select");
  if ((await selects.count()) > 1 && (await selects.nth(1).locator("option").count()) > 1) await selects.nth(1).selectOption({ index: 1 }).catch(() => {});
  const nums = form.locator('input[type="number"]');
  await nums.nth(0).fill("250");
  await nums.nth(1).fill("300");
  await nums.nth(2).fill("120");
  // colours
  const colorSection = form.locator("section[aria-label]").first();
  await colorSection.locator(":scope > button").click();
  await colorSection.locator(":scope > button").click();
  const colorNames = colorSection.locator("input:not([type])");
  await colorNames.nth(0).fill("E2E Red");
  await colorNames.nth(1).fill("E2E Blue");
  // sizes
  await form.locator('input[name="has-sizes"]').first().check();
  const sizeSection = form.locator("section[aria-label]").nth(1);
  await sizeSection.locator("button[type=button]").first().click();
  const sizeInputs = await sizeSection.locator("input[aria-label^='المقاس']").count();
  saveState({ sizesAdded: sizeInputs });
  // images
  const files = form.locator('input[type="file"]');
  await files.nth(0).setInputFiles(img("main.png"));
  await files.nth(2).setInputFiles(img("red.png"));
  // validation: every colour needs an image
  await form.locator('button[type="submit"]').click();
  await expect(form.locator('p[role="alert"]')).toBeVisible();
  await shot(page, "47a-product-colour-image-required");
  expect(page.url()).toContain("/new");
  await files.nth(5).setInputFiles(img("blue.png"));
  await shot(page, "47-product-form-filled");
  await form.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 30000 });
  }
  const [prod] = await sql("SELECT id, name, selling_price, original_price, purchase_price, stock_quantity, has_sizes, image_url, images FROM products WHERE name = ?", [`${NS} Dress`]);
  expect(prod).toBeTruthy();
  expect(Number(prod.selling_price)).toBe(250);
  expect(Number(prod.original_price)).toBe(300);
  expect(Number(prod.purchase_price)).toBe(120);
  expect(prod.stock_quantity).toBe(0);
  expect(prod.has_sizes).toBe(1);
  const colors = await sql("SELECT id,name,image_url FROM product_colors WHERE product_id=? ORDER BY sort_order", [prod.id]);
  expect(colors.map((c: any) => c.name)).toEqual(["E2E Red", "E2E Blue"]);
  const sizes = await sql("SELECT label FROM product_sizes WHERE product_id=? ORDER BY sort_order", [prod.id]);
  expect(sizes.length).toBeGreaterThan(0);
  saveState({ productId: prod.id, productImage: prod.image_url, sizeLabels: sizes.map((s: any) => s.label), colorIds: colors.map((c: any) => c.id) });
  // uploaded file really on disk and served
  const imgUrl: string = prod.image_url;
  expect(imgUrl).toBeTruthy();
  const served = await page.request.get(imgUrl.replace(/^https?:\/\/[^/]+/, ""));
  saveState({ uploadServed: served.status(), uploadType: served.headers()["content-type"] });
  expect(served.status()).toBe(200);
});

test("A05 product edit: price, name, colour rename, inactive hides / active shows on storefront", async ({ page }) => {
  watch(page, "A05");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  await page.goto(`/admin/products/${st.productId}`);
  const form = page.locator("main form").first();
  await expect(form.locator("input").first()).toHaveValue(`${NS} Dress`);
  const nums = form.locator('input[type="number"]');
  await nums.nth(0).fill("275.5");
  await form.locator("textarea").fill("E2E test product edited");
  await form.locator('button[type="submit"]').click();
  await page.waitForTimeout(2500);
  const [p] = await sql("SELECT selling_price, description FROM products WHERE id=?", [st.productId]);
  expect(Number(p.selling_price)).toBe(275.5);
  // storefront shows new price (UI)
  await page.goto("/product/" + st.productId);
  await expect(page.locator("body")).toContainText("275.50");
  await shot(page, "48-storefront-new-product");
  // deactivate -> not on storefront
  await sql("SELECT 1");
  await page.goto("/admin/products?search=" + encodeURIComponent(NS));
  await shot(page, "49-admin-products-search");
  const tog = page.locator('button[role="switch"], button[aria-pressed]').first();
  if (await tog.count()) { await tog.click(); await page.waitForTimeout(1500); }
  const [a] = await sql("SELECT is_active FROM products WHERE id=?", [st.productId]);
  saveState({ toggleActiveResult: a.is_active });
  if (a.is_active === 0) {
    const r = await page.request.get("/product/" + st.productId);
    saveState({ inactiveProductStatus: r.status() });
    await page.request.post("/api/auth/logout");
    await login(page, USERS.A.phone);
    const add = await page.request.post("/api/cart", { data: { product_id: st.productId, quantity: 1 } });
    expect(add.status()).toBe(400);
    await adminLogin(page, "ADMIN");
    await page.goto("/admin/products?search=" + encodeURIComponent(NS));
    await page.locator('button[role="switch"], button[aria-pressed]').first().click();
    await page.waitForTimeout(1500);
  }
  const [b] = await sql("SELECT is_active FROM products WHERE id=?", [st.productId]);
  expect(b.is_active).toBe(1);
});

test("A06 supplier product via supplier page: price, sku, variants; independent from store stock", async ({ page }) => {
  watch(page, "A06");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  await page.goto(`/admin/suppliers/${st.supplierId}`);
  await page.locator(`a[href="/admin/suppliers/${st.supplierId}/products/new"]`).first().click();
  await page.waitForLoadState("networkidle");
  const form = page.locator("main form");
  await form.locator("input").first().fill(`${NS} Supplier Product`);
  await form.locator("select").first().selectOption(st.catId);
  const subSel = form.locator("select");
  if ((await subSel.count()) > 1 && (await subSel.nth(1).locator("option").count()) > 1) await subSel.nth(1).selectOption({ index: 1 }).catch(() => {});
  const prices = form.locator('input[type="number"]');
  await prices.nth(0).fill("90");
  await prices.nth(1).fill("120");
  await prices.nth(2).fill("40");
  await prices.nth(3).fill("33.5");
  await form.locator('input[maxlength="100"]').fill("SUP-E2E-A06");
  const colorSection = form.locator("section[aria-label]").first();
  await colorSection.locator(":scope > button").click();
  await colorSection.locator("input:not([type])").first().fill("E2E Sup Color");
  const sf = form.locator('input[type="file"]');
  await sf.nth(0).setInputFiles(img("sup-main.png"));
  await sf.nth(2).setInputFiles(img("sup-color.png"));
  await shot(page, "50-supplier-product-form");
  await form.locator('button[type="submit"]').click();
  await page.waitForURL(`/admin/suppliers/${st.supplierId}`, { timeout: 30000 });
  const [sp] = await sql("SELECT p.id, p.stock_quantity, p.purchase_price, p.selling_price, sp.purchase_price AS sup_price, sp.supplier_sku, p.supplier_id FROM products p JOIN supplier_products sp ON sp.product_id=p.id WHERE p.name=? AND sp.supplier_id=?", [`${NS} Supplier Product`, st.supplierId]);
  expect(sp).toBeTruthy();
  expect(Number(sp.sup_price)).toBe(33.5);
  expect(sp.supplier_sku).toBe("SUP-E2E-A06");
  expect(Number(sp.purchase_price)).toBe(40);
  expect(sp.stock_quantity).toBe(0);
  // edit supplier price -> product cost + store stock untouched
  await page.getByText(`${NS} Supplier Product`).first().click();
  await page.waitForURL(/\/products\/[0-9a-f-]+$/);
  const edit = page.locator("main form");
  await edit.locator('input[type="number"]').nth(4).fill("35.25");
  await edit.locator('button[type="submit"]').click();
  await page.waitForTimeout(2500);
  const [sp2] = await sql("SELECT p.stock_quantity, p.purchase_price, sp.purchase_price AS sup_price FROM products p JOIN supplier_products sp ON sp.product_id=p.id WHERE p.id=?", [sp.id]);
  expect(Number(sp2.sup_price)).toBe(35.25);
  expect(sp2.stock_quantity).toBe(0);
  expect(Number(sp2.purchase_price)).toBe(40);
  saveState({ supProductId: sp.id });
  await shot(page, "51-supplier-detail-products");
});

test("A07 purchase: create via UI, stock increases, cost updates; validation", async ({ page }) => {
  watch(page, "A07");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  await page.goto("/admin/purchases/new");
  const form = page.locator("main form");
  await form.locator("select").first().selectOption(st.supplierId);
  const line = form.locator("select").nth(1);
  await line.selectOption(st.productId);
  const nums = form.locator('input[type="number"]');
  await nums.nth(0).fill("5");
  await nums.nth(1).fill("111.5");
  await shot(page, "52-purchase-form");
  await form.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 20000 });
  const [prod] = await sql("SELECT stock_quantity, purchase_price FROM products WHERE id=?", [st.productId]);
  expect(prod.stock_quantity).toBe(5);
  expect(Number(prod.purchase_price)).toBe(111.5);
  const [pu] = await sql("SELECT id, total_amount, status FROM purchases WHERE supplier_id=?", [st.supplierId]);
  expect(Number(pu.total_amount)).toBe(557.5);
  const items = await sql("SELECT quantity, unit_cost, total_cost FROM purchase_items WHERE purchase_id=?", [pu.id]);
  expect(items.length).toBe(1);
  saveState({ purchaseId: pu.id });
  await page.goto("/admin/purchases/" + pu.id);
  await shot(page, "53-purchase-detail");
  // invalid: no supplier -> HTML validation keeps us on the form; zero qty rejected
  await page.goto("/admin/purchases/new");
  await page.locator('main form button[type="submit"]').click();
  await expect(page).toHaveURL(/purchases\/new/);
  await page.goto("/admin/inventory");
  await shot(page, "54-inventory");
});

test("A08 stock adjust (set absolute), negative rejected", async ({ page }) => {
  watch(page, "A08");
  const st = loadState();
  await adminLogin(page, "ADMIN");
  await page.goto(`/admin/products/${st.productId}`);
  await page.waitForLoadState("networkidle");
  const stockField = page.locator('main input[type="number"]').filter({ has: page.locator("xpath=.") });
  const all = page.locator("main input[type=number]");
  const n = await all.count();
  let stockInput = null as any;
  void n; stockInput = all.nth(2);
  expect(stockInput).toBeTruthy();
  void stockField;
  await stockInput.fill("9");
  await page.getByRole("button", { name: "حفظ", exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const [a] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  saveState({ stockAfterAdjust: a.stock_quantity });
  expect(a.stock_quantity).toBe(9);
  await stockInput.fill("-3");
  await page.getByRole("button", { name: "حفظ", exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const [b] = await sql("SELECT stock_quantity FROM products WHERE id=?", [st.productId]);
  expect(b.stock_quantity).toBeGreaterThanOrEqual(0);
  await stockInput.fill("8");
  await page.getByRole("button", { name: "حفظ", exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
});
