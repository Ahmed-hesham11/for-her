# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 03-ui-security.spec.ts >> U05 checkout invalid data is rejected and creates no order (UI)
- Location: specs\03-ui-security.spec.ts:78:1

# Error details

```
Test timeout of 300000ms exceeded.
```

```
Error: page.waitForURL: Test timeout of 300000ms exceeded.
=========================== logs ===========================
waiting for navigation until "load"
============================================================
```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - alert [ref=e2]
  - generic [ref=e3]:
    - banner [ref=e4]:
      - generic [ref=e5]:
        - link "FOR HER" [ref=e6] [cursor=pointer]:
          - /url: /
        - generic [ref=e7]:
          - group "Switch language" [ref=e8]:
            - button "EN" [pressed] [ref=e9]
            - button "عربي" [ref=e10]
          - link "Back to Shop" [ref=e11] [cursor=pointer]:
            - /url: /
            - generic [aria-hidden] [ref=e12]: ←
            - text: Back to Shop
    - main [ref=e13]:
      - generic [ref=e14]:
        - generic [ref=e15]:
          - paragraph [ref=e17]: For Her
          - generic [ref=e18]:
            - paragraph [ref=e19]: Timeless Details
            - paragraph [ref=e20]: Accessories thatmake you shine.
          - generic [ref=e21]: Est. Elegance
        - generic [ref=e25]:
          - paragraph [ref=e26]: Welcome Back
          - heading "Sign In" [level=1] [ref=e28]
          - paragraph [ref=e29]: Sign in to continue your FOR HER journey.
          - generic [ref=e31]:
            - generic [ref=e32]:
              - text: Phone Number
              - textbox "Phone Number" [ref=e33]:
                - /placeholder: 01xxxxxxxxx
                - text: "01077711001"
            - generic [ref=e34]:
              - text: Password
              - textbox "Password" [ref=e35]:
                - /placeholder: "********"
                - text: E2e-Pass-1234
            - paragraph [ref=e36]: "Failed to execute 'json' on 'Response': Unexpected end of JSON input"
            - button "Sign In" [ref=e37]
            - paragraph [ref=e38]:
              - text: Don’t have an account?
              - link "Create one" [ref=e39] [cursor=pointer]:
                - /url: /register
```

# Test source

```ts
  1  | import { expect, type Page } from "@playwright/test";
  2  | import fs from "node:fs";
  3  | import path from "node:path";
  4  | export const NS = "zz_e2e_1122_";
  5  | export const PASSWORD = "E2e-Pass-1234";
  6  | export const USERS = {
  7  |   A: { name: `${NS} Customer A`, phone: "01077711001" },
  8  |   B: { name: `${NS} Customer B`, phone: "01077711002" },
  9  |   ADMIN: { name: `${NS} Admin`, phone: "01077711003" },
  10 |   SUPER: { name: `${NS} SuperAdmin`, phone: "01077711004" },
  11 | };
  12 | const RES = path.resolve(__dirname, "../results");
  13 | export const SHOTS = path.join(RES, "shots");
  14 | fs.mkdirSync(SHOTS, { recursive: true });
  15 | const STATE = path.join(RES, "state.json");
  16 | export const loadState = (): Record<string, any> => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; } };
  17 | export const saveState = (patch: Record<string, any>) => fs.writeFileSync(STATE, JSON.stringify({ ...loadState(), ...patch }, null, 1));
  18 | export const shot = (page: Page, name: string, full = false) => page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: full });
  19 | 
  20 | export async function login(page: Page, phone: string, password = PASSWORD) {
  21 |   await page.goto("/login");
  22 |   await page.getByPlaceholder("01xxxxxxxxx").fill(phone);
  23 |   await page.getByPlaceholder("********").fill(password);
  24 |   await page.locator("form button[type=submit]").click();
> 25 |   await page.waitForURL((u) => !u.pathname.startsWith("/login"));
     |              ^ Error: page.waitForURL: Test timeout of 300000ms exceeded.
  26 | }
  27 | 
  28 | // Records console errors / failed requests / any request leaving 127.0.0.1:3211 into results/browser-issues.jsonl
  29 | const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzT8AAAAASUVORK5CYII=", "base64");
  30 | export async function clean(page: Page) {
  31 |   await page.context().clearCookies();
  32 |   await page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
  33 | }
  34 | export function watch(page: Page, label: string) {
  35 |   const f = path.join(RES, "browser-issues.jsonl");
  36 |   void page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
  37 |   // Isolation: nothing may leave the machine. Live-site product images are answered with a local 1x1 PNG, everything else is blocked.
  38 |   void page.context().route((u) => !/^(http:\/\/127\.0\.0\.1:3211|data:|blob:)/.test(u.href), (route) => {
  39 |     const u = route.request().url();
  40 |     fs.appendFileSync(f, JSON.stringify({ test: label, kind: "INTERCEPTED-EXTERNAL", text: u.slice(0, 160).replace(/\/uploads\/.*/, "/uploads/…") }) + "\n");
  41 |     if (/^https:\/\/forher-272\.com\/uploads\//.test(u)) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  42 |     return route.abort();
  43 |   });
  44 |   const rec = (o: object) => fs.appendFileSync(f, JSON.stringify({ test: label, ...o }) + "\n");
  45 |   page.on("console", (m) => { if (m.type() === "error") rec({ kind: "console", text: m.text().slice(0, 300), url: page.url() }); });
  46 |   page.on("pageerror", (e) => rec({ kind: "pageerror", text: e.message.slice(0, 300), url: page.url() }));
  47 |   page.on("response", (r) => { if (r.status() >= 400) rec({ kind: "http" + r.status(), text: r.request().method() + " " + r.url().replace("http://127.0.0.1:3211", ""), url: page.url() }); });
  48 |   page.on("requestfailed", (r) => rec({ kind: "reqfailed", text: r.url().slice(0, 200) + " " + (r.failure()?.errorText ?? ""), url: page.url() }));
  49 | }
  50 | export async function register(page: Page, name: string, phone: string, pw = PASSWORD) {
  51 |   await page.goto("/register");
  52 |   await page.getByPlaceholder("Your name").fill(name);
  53 |   await page.getByPlaceholder("01xxxxxxxxx").fill(phone);
  54 |   const p = page.getByPlaceholder("********");
  55 |   await p.nth(0).fill(pw);
  56 |   await p.nth(1).fill(pw);
  57 |   await page.getByRole("checkbox").check();
  58 |   await page.locator("form button[type=submit]").click();
  59 | }
  60 | export { expect };
  61 | export { test } from "@playwright/test";
  62 | // Idempotent reset of a test user's cart + wishlist through the public API (test accounts only).
  63 | export async function resetCartWishlist(page: Page, phone: string) {
  64 |   await page.request.post("/api/auth/logout");
  65 |   await login(page, phone);
  66 |   for (const i of (await (await page.request.get("/api/cart")).json()).items) await page.request.delete("/api/cart?item_id=" + i.lineId);
  67 |   for (const i of (await (await page.request.get("/api/wishlist")).json()).items) await page.request.delete("/api/wishlist?product_id=" + i.id);
  68 |   await page.request.post("/api/auth/logout");
  69 | }
  70 | // Direct read access to the isolated clone for verification (loopback, dedicated user).
  71 | import { createRequire } from "node:module";
  72 | const req = createRequire("C:/Users/Ahmed/Desktop/for-her/package.json");
  73 | // Connects to the real Hostinger DB using DATABASE_URL from .env.local (never printed / stored).
  74 | export async function rawConn() {
  75 |   const mysql = req("mysql2/promise");
  76 |   const line = fs.readFileSync("C:/Users/Ahmed/Desktop/for-her/.env.local", "utf8").split(String.fromCharCode(10)).map((l) => l.trim()).find((l) => l.startsWith("DATABASE_URL="))!;
  77 |   return mysql.createConnection({ uri: line.slice(13), dateStrings: true, connectTimeout: 20000 });
  78 | }
  79 | export async function sql<T = any>(query: string, params: any[] = []): Promise<T[]> {
  80 |   const c = await rawConn();
  81 |   try { const [rows] = await c.query(query, params); return rows as T[]; } finally { await c.end(); }
  82 | }
  83 | export async function adminLogin(page: Page, who: "ADMIN" | "SUPER" = "ADMIN") {
  84 |   await page.context().clearCookies();
  85 |   await page.context().addCookies([{ name: "forher_locale", value: "en", url: "http://127.0.0.1:3211" }]);
  86 |   await login(page, USERS[who].phone);
  87 | }
  88 | export const PNG_BUF = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzT8AAAAASUVORK5CYII=", "base64");
  89 | 
```