import { test, expect, USERS, login, watch, shot, saveState, sql, adminLogin } from "./helpers";
test.describe.configure({ mode: "serial" });
// Super admin (promoted by a single-row SQL on the exact test profile id) promotes the test ADMIN account through the real UI.
test("R01 super admin promotes the test admin account via /admin/users", async ({ page }) => {
  watch(page, "R01");
  const [sup] = await sql("SELECT role FROM profiles WHERE phone_1=?", [USERS.SUPER.phone]);
  expect(sup.role).toBe("super_admin");
  const [before] = await sql("SELECT id, role FROM profiles WHERE phone_1=?", [USERS.ADMIN.phone]);
  if (before.role === "admin") { saveState({ adminProfileId: before.id, rolePromotedInEarlierRun: true }); return; } // promoted via UI in the previous run (audit log row set_role)
  expect(before.role).toBe("customer");
  await adminLogin(page, "SUPER");
  await page.goto("/admin/users?search=" + encodeURIComponent(USERS.ADMIN.name));
  await page.waitForLoadState("networkidle");
  await shot(page, "07-super-users-list");
  await expect(page.locator("main table tbody tr")).toHaveCount(1);
  await page.locator("main table button[type=button]").first().click();
  await page.waitForTimeout(2000);
  const [after] = await sql("SELECT role FROM profiles WHERE id=?", [before.id]);
  expect(after.role).toBe("admin");
  saveState({ adminProfileId: before.id });
});
