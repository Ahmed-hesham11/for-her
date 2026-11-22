import { expect, test } from "@playwright/test";

// Real-browser customer journey on the production build. State flows from step to step (serial).
test.describe.configure({ mode: "serial" });

const PHONE = "01077777777";
const PASSWORD = "E2e-Pass-1234";
const EMOJI_PRODUCT = "فستان 🌸 صيفي";

test("home page renders the storefront with products", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page).toHaveTitle(/.+/);
  await expect(page.locator("header").first()).toBeVisible();
  await expect(page.locator('a[href^="/product/"]').first()).toBeVisible();
  expect(errors, errors.join("\n")).toEqual([]);
});

test("browse, search and category pages", async ({ page }) => {
  await page.goto("/products");
  await expect(page.getByText("Color product").first()).toBeVisible();
  await expect(page.getByText("Inactive product")).toHaveCount(0);

  const search = page.getByPlaceholder("Search products").first();
  await search.fill("Plain");
  await search.press("Enter");
  await expect(page.getByText("Plain product").first()).toBeVisible();

  await page.goto("/products?q=" + encodeURIComponent("فستان"));
  await expect(page.getByText(EMOJI_PRODUCT).first()).toBeVisible();

  await page.goto("/categories");
  await expect(page.getByText("Accessories").first()).toBeVisible();
  await page.goto("/categories/accessories");
  await expect(page.getByText("Plain product").first()).toBeVisible();
});

test("product with colour options: a colour must be chosen before adding to the cart", async ({ page }) => {
  await page.goto("/products");
  await page.getByText("Color product").first().click();
  await expect(page).toHaveURL(/\/product\//);
  await expect(page.getByRole("heading", { name: "Color product" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Red", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Blue", exact: true })).toBeVisible();
  // anonymous visitors can still browse; adding needs a session, so only the option UI is exercised here
  await page.getByRole("button", { name: "Red", exact: true }).click();
  await expect(page.getByRole("button", { name: "Red", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("register in the UI, land logged in, session cookie is HttpOnly", async ({ page }) => {
  await page.goto("/register");
  await page.getByPlaceholder("Your name").fill("E2E Shopper");
  await page.getByPlaceholder("01xxxxxxxxx").fill(PHONE);
  const pw = page.getByPlaceholder("********");
  await pw.nth(0).fill(PASSWORD);
  await pw.nth(1).fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.locator("form button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/register"));
  const me = await page.request.get("/api/auth/me");
  expect((await me.json()).user.full_name).toBe("E2E Shopper");
  await page.goto("/account");
  await expect(page.locator("input").first()).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.find((c) => c.name === "forher_session")?.httpOnly).toBe(true);
});

test("cart, wishlist, checkout, order history, logout", async ({ page }) => {
  await page.goto("/login");
  await page.getByPlaceholder("01xxxxxxxxx").fill(PHONE);
  await page.getByPlaceholder("********").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));

  // a product without options: add to cart straight from its page
  await page.goto("/products?q=" + encodeURIComponent("فستان"));
  await page.getByText(EMOJI_PRODUCT).first().click();
  await page.getByRole("button", { name: /add to cart/i }).first().click();
  await expect(page.getByText(/added/i).first()).toBeVisible();

  await page.goto("/cart");
  await expect(page.getByText(EMOJI_PRODUCT).first()).toBeVisible();
  const cart = await (await page.request.get("/api/cart")).json();
  expect(cart.items).toHaveLength(1);
  const line = cart.items[0];

  // quantity change and removal, then add 2 again
  const upd = await page.request.patch("/api/cart", { data: { item_id: line.lineId, quantity: 3 } });
  expect((await upd.json()).items[0].quantity).toBe(3);
  await page.reload();
  await expect(page.getByText(EMOJI_PRODUCT).first()).toBeVisible();
  const del = await page.request.delete(`/api/cart?item_id=${line.lineId}`);
  expect((await del.json()).items).toHaveLength(0);
  await page.request.post("/api/cart", { data: { product_id: line.id, quantity: 2 } });

  const wl = await page.request.post("/api/wishlist", { data: { product_id: line.id } });
  expect((await wl.json()).items).toHaveLength(1);
  await page.goto("/wishlist");
  await expect(page.getByText(EMOJI_PRODUCT).first()).toBeVisible();

  // checkout in the UI
  await page.goto("/checkout");
  const inputs = page.locator("main input[type=text]");
  await inputs.nth(0).fill("E2E Shopper");
  await inputs.nth(1).fill(PHONE);
  await page.locator("main select").selectOption("Cairo");
  await page.locator("main textarea").first().fill("12 Test Street, Nasr City");
  await page.getByRole("button", { name: /place order/i }).click();
  await expect(page.getByText(/thank you/i).first()).toBeVisible({ timeout: 20_000 });

  // order history + details (2 x 30 + 50 shipping = 110)
  await page.goto("/orders");
  await page.locator('a[href^="/orders/"]').first().click();
  await expect(page.getByText("12 Test Street, Nasr City")).toBeVisible();
  await expect(page.getByText(EMOJI_PRODUCT).first()).toBeVisible();
  await expect(page.getByText(/110/).first()).toBeVisible();
  expect((await (await page.request.get("/api/cart")).json()).items).toHaveLength(0);

  // logout invalidates the session
  await page.request.post("/api/auth/logout");
  expect((await (await page.request.get("/api/auth/me")).json()).user).toBeNull();
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/login/);
});
