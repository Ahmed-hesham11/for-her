import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const PASSWORD = "E2e-Pass-1234";

async function loginAs(page: Page, phone: string) {
  await page.goto("/login");
  await page.getByPlaceholder("01xxxxxxxxx").fill(phone);
  await page.getByPlaceholder("********").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test("anonymous visitors go to login; customers are bounced from /admin", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login/);
  await loginAs(page, "01000000001");
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/unauthorized/);
});

test("admin dashboard and operations pages render real data without client errors", async ({ page }) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  await loginAs(page, "01000000003");
  await page.goto("/admin");
  await expect(page.locator("body")).toContainText(/\d/);
  for (const path of ["/admin/products", "/admin/categories", "/admin/orders", "/admin/inventory", "/admin/suppliers", "/admin/purchases", "/admin/shipping", "/admin/customers"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page).toHaveURL(new RegExp(path));
  }
  await page.goto("/admin/products");
  await expect(page.getByText("Plain product").first()).toBeVisible();
  await page.goto("/admin/products?search=" + encodeURIComponent("فستان"));
  await expect(page.getByText("فستان 🌸 صيفي").first()).toBeVisible();
  expect(failures).toEqual([]);
});

test("admin creates a supplier through the form; a plain admin is kept out of coupons", async ({ page }) => {
  await loginAs(page, "01000000003");
  await page.goto("/admin/suppliers/new");
  await page.locator("form input").first().fill("E2E مورد 🌟");
  await page.locator("form button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.endsWith("/new"));
  await page.goto("/admin/suppliers");
  await expect(page.getByText("E2E مورد 🌟").first()).toBeVisible();
  await page.goto("/admin/coupons");
  await expect(page).toHaveURL(/unauthorized/);
});

test("supplier product uses the product form, saves variants and edits supplier details", async ({ page }) => {
  await loginAs(page, "01000000003");
  const supplierId = "f0000000-0000-4000-8000-000000000001";
  const productName = "Supplier Form E2E Product";
  await page.goto(`/admin/suppliers/${supplierId}`);
  await page.locator(`a[href="/admin/suppliers/${supplierId}/products/new"]`).first().click();

  const form = page.locator("main form");
  await expect(form).toBeVisible();
  await expect(form.locator("input").first()).toHaveAttribute("required", "");
  await expect(form.locator("select").first()).toHaveAttribute("required", "");
  await form.locator("input").first().fill(productName);
  await form.locator("textarea").fill("Product created from a supplier page");
  await form.locator("select").first().selectOption({ label: "Accessories" });
  const prices = form.locator('input[type="number"]');
  await prices.nth(0).fill("24.50");
  await prices.nth(1).fill("30.00");
  await prices.nth(2).fill("8.00");
  await prices.nth(3).fill("7.25");
  await form.locator('input[maxlength="100"]').fill("SUP-E2E-100");

  const colorSection = form.locator("section[aria-label]").first();
  await colorSection.locator(":scope > button").click();
  await colorSection.locator(":scope > button").click();
  const colorNames = colorSection.locator("input:not([type])");
  await colorNames.nth(0).fill("Azure custom");
  await colorNames.nth(1).fill("Rose custom");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzT8AAAAASUVORK5CYII=", "base64");
  const image = (name: string) => ({ name, mimeType: "image/png", buffer: png });
  const imageInputs = form.locator('input[type="file"]');
  await imageInputs.nth(0).setInputFiles(image("product.png"));
  await imageInputs.nth(2).setInputFiles(image("azure.png"));
  await imageInputs.nth(5).setInputFiles(image("rose.png"));
  await expect(form.locator('img[src^="blob:"]')).toHaveCount(3);

  await form.locator('button[type="submit"]').click();
  await page.waitForURL(`/admin/suppliers/${supplierId}`);
  await expect(page.getByText(productName).first()).toBeVisible();
  await page.getByText(productName).first().click();
  await page.waitForURL(new RegExp(`/admin/suppliers/${supplierId}/products/[0-9a-f-]+$`));

  const editForm = page.locator("main form");
  await expect(editForm.locator("input").first()).toHaveValue(productName);
  await expect(editForm.locator('input[maxlength="100"]')).toHaveValue("SUP-E2E-100");
  await expect(editForm.locator('input[type="number"]').nth(4)).toHaveValue("7.25");
  const editColors = editForm.locator("section[aria-label]").first().locator("input:not([type])");
  await expect(editColors).toHaveCount(2);
  await editColors.nth(0).fill("Azure updated");
  await editForm.locator('input[type="number"]').nth(4).fill("8.50");
  await editForm.locator('button[type="submit"]').click();
  await expect(editForm.getByText("تم تحديث المنتج.")).toBeVisible();
  await page.reload();
  const savedForm = page.locator("main form");
  await expect(savedForm.locator('input[type="number"]').nth(4)).toHaveValue("8.5");
  await expect(savedForm.locator('input[maxlength="100"]')).toHaveValue("SUP-E2E-100");
  await expect(savedForm.locator("section[aria-label]").first().locator("input:not([type])").nth(0)).toHaveValue("Azure updated");

  await page.goto("/admin/products/new");
  await expect(page.getByText("بيانات المورد", { exact: true })).toHaveCount(0);
  await expect(page.locator("main form input[type=number]")).toHaveCount(4);
});

test("super admin: coupons, users and reports", async ({ page }) => {
  await loginAs(page, "01000000004");
  await page.goto("/admin/coupons");
  await expect(page.getByText("PCT10").first()).toBeVisible();
  await page.goto("/admin/users");
  await expect(page.getByText("Super Admin").first()).toBeVisible();
  await page.goto("/admin/?from=2026-01-01&to=2026-12-31");
  await expect(page.locator("body")).toContainText(/\d/);
});
