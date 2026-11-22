# 04 — Staging runbook (without SSH)

Legend as in 01. **Nothing here has been executed against Hostinger.** Every step touching Hostinger is **[APPROVAL]**.

## 1. Key fact that makes staging cheap
The live site reads **Supabase** today. Nothing the live site does touches MariaDB until the environment variables and the code are switched at cutover. So the MariaDB database `u893466605_for_her` is, until then, an isolated database nobody uses — effectively a staging database — and the real site is unaffected by anything done in it.

## 2. What staging can and cannot be on this plan
| Option | Needs | Verdict |
|---|---|---|
| **A. Local app + Hostinger DB over Remote MySQL** (run `npm start` on your PC with `DATABASE_URL` pointing at Hostinger) | hPanel → Databases → *Remote MySQL*: allow-list **your public IP** for this DB (additive, reversible, no DNS) | **Recommended stage 1.** Tests everything about the database on the real server (privileges, isolation, strict mode, SKIP LOCKED, data load) with zero hosting changes. Does **not** test Hostinger's Node runtime |
| **B. Second Node.js web app on a staging subdomain** | plan allows another app/subdomain (Business: several [DOCS, third-party]); creating a subdomain adds a DNS record (additive; the brief says no DNS changes — **ask first**); a second GitHub-connected app on a `staging` branch | Tests the Node 22 runtime, build and restart on Hostinger. **[UNVERIFIED]** whether this plan allows it |
| **C. Replace the live app temporarily** | — | **Rejected** (brief: do not overwrite production to test) |
If B is impossible, the Hostinger runtime is first exercised at cutover; the mitigation is the tested rollback in 07 and a short, monitored window. State this limitation to yourself before approving cutover.

## 3. Stage 0 — local, already done — [LOCAL]
Full automated suite on Docker MariaDB 11.8.9 (229/229, both with and without triggers), Playwright E2E 9/9, production build, binary-logging/no-SUPER server test for the schema, session settings and pool (see 01 §5.1), gated import tool rehearsed/executed on throw-away local databases (05 §4).

## 4. Stage 1 — Hostinger DB from your PC [APPROVAL for each step]
Prerequisites: Remote MySQL allow-list for your IP; the DB password (stays in your shell, not chat); Node installed on your PC; repository checked out on the migration branch (never `main`).
```
# PowerShell, same window for all steps; the password is read from the prompt, not typed into a command line history
$pw = Read-Host -AsSecureString "DB password"; $env:PROBE_DATABASE_URL = "mysql://u893466605_ahmed_hesham:" + [uri]::EscapeDataString([Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw))) + "@<HOST>:<PORT>/u893466605_for_her"
```
`<HOST>`/`<PORT>` are shown by hPanel → Databases → Remote MySQL (**[UNVERIFIED]**, I do not know them). Then:
1. **Probe (read-only):** `node scripts/deployment/hostinger-probe.mjs` → expect `RESULT: no failed checks`. Read every INFO line. **STOP on any FAIL** (especially the two `SET SESSION` lines — see 01 §5.2).
2. *(Optional, only on a scratch DB, never the live-used one)* `--ddl-probe --expect-scratch-db=<name>` to learn whether triggers are allowed. Not required: the app works without triggers.
3. **Schema load** (creates tables in the **empty** target DB): phpMyAdmin → select `u893466605_for_her` → *Import* → `db/mariadb/001_schema.sql` (no `DELIMITER` blocks any more, so phpMyAdmin handles it). Expect 21 tables, 26 FKs. Optional afterwards: `002_triggers.sql` — expect error 1419 and simply skip it if so.
4. **Export from Supabase** with the existing read-only `scripts/migration/export-supabase.sh <folder outside git>` (needs Docker and the git-ignored `.env.migration`). Staging may use the 2026-11-20 export; production cutover requires a fresh one (06).
5. **Import tool, plan mode** (writes nothing): set `PROD_IMPORT_URL` the same way, then
   `node scripts/deployment/import-production.mjs --export-dir=<export> --expect-host=<HOST> --expect-db=u893466605_for_her --expect-user=u893466605_ahmed_hesham`
6. **Rehearsal** (inserts everything, verifies, **rolls back**):
   `... --rehearse --confirm="IMPORT INTO u893466605_for_her AS u893466605_ahmed_hesham" --writes-frozen --hostinger-backup-confirmed --supabase-backup=<export>` — for a staging rehearsal `--writes-frozen` is not literally true; passing it is your explicit acknowledgement that nothing live is affected (the live site does not use this DB).
7. **Real staging load** (`--execute`, same flags), then:
   `npx tsx --tsconfig tests/tsconfig.json scripts/deployment/pool-check.ts` and `DATABASE_URL=... npx tsx --tsconfig tests/tsconfig.json scripts/migration/smoke-read-paths.ts` (SELECT-only).
8. **App against the staging data**, on your PC: `DATABASE_URL=... NEXT_PUBLIC_SITE_URL=http://localhost:3000 UPLOAD_DIR=<empty temp folder> NEXT_PUBLIC_META_PIXEL_ID= npm run build && npm start` (02 §4). Walk through the checklist in 08 §B.
9. **Reset** before the production load (tool refuses non-empty DBs): phpMyAdmin → select all tables → *Drop*, then repeat step 3. (A scripted reset is deliberately not provided.)

## 5. Stage 2 — Hostinger runtime (only if option B is possible) [APPROVAL]
1. hPanel: add a subdomain / second Node.js app (e.g. `staging`), connect the **same repo, branch `mariadb-migration`**, Node **22**, framework preset Next.js.
2. Environment variables per 02 §4 (staging DB, isolated `UPLOAD_DIR`, pixel empty, **no** `META_*` token/cron). Build-time vars (`NEXT_PUBLIC_*`) before the first build.
3. Deploy; check build log, app start, then 08 §B. Restart/redeploy once to test survival (08 B-23).
4. Protect it from indexing/customers (it has `X-Robots-Tag` on private pages only; ideally add basic auth if hPanel offers password-protected directories **[UNVERIFIED]**). It contains copied customer data.
5. Delete the staging app and its data when finished.

## 6. What I could and could not execute (honest status)
| Item | Executed? |
|---|---|
| All local automated checks, build, E2E | **Yes** (results in 08 §A) |
| Hostinger probe, schema load, import, app run against Hostinger, Node 22 runtime, uploads folder | **No** — needs your credentials/access; tools and procedures are ready |
