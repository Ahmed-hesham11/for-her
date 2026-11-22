import { expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
export const NS = "zz_e2e_1122_";
export const PASSWORD = "E2e-Pass-1234";
export const USERS = {
  A: { name: `${NS} Customer A`, phone: "01077711001" },
  B: { name: `${NS} Customer B`, phone: "01077711002" },
  ADMIN: { name: `${NS} Admin`, phone: "01077711003" },
  SUPER: { name: `${NS} SuperAdmin`, phone: "01077711004" },
};
const RES = path.resolve(__dirname, "../results");
export const SHOTS = path.join(RES, "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const STATE = path.join(RES, "state.json");
export const loadState = (): Record<string, any> => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; } };
export const saveState = (patch: Record<string, any>) => fs.writeFileSync(STATE, JSON.stringify({ ...loadState(), ...patch }, null, 1));
export const shot = (page: Page, name: string, full = false) => page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: full });

export async function login(page: Page, phone: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByPlaceholder("01xxxxxxxxx").fill(phone);
  await page.getByPlaceholder("********").fill(password);
  await page.locator("form button[type=submit]").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

// Records console errors / failed requests / any request leaving 127.0.0.1:3211 into results/browser-issues.jsonl
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzT8AAAAASUVORK5CYII=", "base64");
export async function clean(page: Page) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
}
export function watch(page: Page, label: string) {
  const f = path.join(RES, "browser-issues.jsonl");
  void page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
  // Isolation: nothing may leave the machine. Live-site product images are answered with a local 1x1 PNG, everything else is blocked.
  void page.context().route((u) => !/^(http:\/\/127\.0\.0\.1:3211|data:|blob:)/.test(u.href), (route) => {
    const u = route.request().url();
    fs.appendFileSync(f, JSON.stringify({ test: label, kind: "INTERCEPTED-EXTERNAL", text: u.slice(0, 160).replace(/\/uploads\/.*/, "/uploads/…") }) + "\n");
    if (/^https:\/\/forher-272\.com\/uploads\//.test(u)) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    return route.abort();
  });
  const rec = (o: object) => fs.appendFileSync(f, JSON.stringify({ test: label, ...o }) + "\n");
  page.on("console", (m) => { if (m.type() === "error") rec({ kind: "console", text: m.text().slice(0, 300), url: page.url() }); });
  page.on("pageerror", (e) => rec({ kind: "pageerror", text: e.message.slice(0, 300), url: page.url() }));
  page.on("response", (r) => { if (r.status() >= 400) rec({ kind: "http" + r.status(), text: r.request().method() + " " + r.url().replace("http://127.0.0.1:3211", ""), url: page.url() }); });
  page.on("requestfailed", (r) => rec({ kind: "reqfailed", text: r.url().slice(0, 200) + " " + (r.failure()?.errorText ?? ""), url: page.url() }));
}
export async function register(page: Page, name: string, phone: string, pw = PASSWORD) {
  await page.goto("/register");
  await page.getByPlaceholder("Your name").fill(name);
  await page.getByPlaceholder("01xxxxxxxxx").fill(phone);
  const p = page.getByPlaceholder("********");
  await p.nth(0).fill(pw);
  await p.nth(1).fill(pw);
  await page.getByRole("checkbox").check();
  await page.locator("form button[type=submit]").click();
}
export { expect };
export { test } from "@playwright/test";
// Idempotent reset of a test user's cart + wishlist through the public API (test accounts only).
export async function resetCartWishlist(page: Page, phone: string) {
  await page.request.post("/api/auth/logout");
  await login(page, phone);
  for (const i of (await (await page.request.get("/api/cart")).json()).items) await page.request.delete("/api/cart?item_id=" + i.lineId);
  for (const i of (await (await page.request.get("/api/wishlist")).json()).items) await page.request.delete("/api/wishlist?product_id=" + i.id);
  await page.request.post("/api/auth/logout");
}
// Direct read access to the isolated clone for verification (loopback, dedicated user).
import { createRequire } from "node:module";
const req = createRequire("C:/Users/Ahmed/Desktop/for-her/package.json");
// Connects to the real Hostinger DB using DATABASE_URL from .env.local (never printed / stored).
export async function rawConn() {
  const mysql = req("mysql2/promise");
  const line = fs.readFileSync("C:/Users/Ahmed/Desktop/for-her/.env.local", "utf8").split(String.fromCharCode(10)).map((l) => l.trim()).find((l) => l.startsWith("DATABASE_URL="))!;
  return mysql.createConnection({ uri: line.slice(13), dateStrings: true, connectTimeout: 20000 });
}
export async function sql<T = any>(query: string, params: any[] = []): Promise<T[]> {
  const c = await rawConn();
  try { const [rows] = await c.query(query, params); return rows as T[]; } finally { await c.end(); }
}
export async function adminLogin(page: Page, who: "ADMIN" | "SUPER" = "ADMIN") {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
  await login(page, USERS[who].phone);
}
export const PNG_BUF = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzT8AAAAASUVORK5CYII=", "base64");
