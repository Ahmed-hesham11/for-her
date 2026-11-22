# 06 — Production cutover plan (DO NOT EXECUTE without approval)

Legend as in 01. The goal: the **same site, domain, hosting account, uploads and URLs**; only the database changes (Supabase → Hostinger MariaDB). No DNS change. Supabase stays untouched and running.

## 0. Preconditions (all must be true — otherwise NO-GO)
- [ ] Staging gates in 04 passed on Hostinger (at least Stage 1: probe, schema load, rehearsal, execute, app run against it, checklist 08 §B).
- [ ] If Stage 2 was not possible: you accept that Hostinger's Node runtime is first exercised at cutover (see 04 §2).
- [ ] Image audit (03 §3) run; missing files = 0, or each gap understood.
- [ ] Code reviewed by you; committed to branch **`mariadb-migration`** (never directly to the connected production branch). **[APPROVAL]** to commit/push.
- [ ] Rollback artefacts ready (07): `bcd40e5` identified, Supabase env vars present, Supabase backup fresh.
- [ ] Agreed maintenance window and who watches the site for 2 h afterwards.

## 1. Backups (before the window) 🔒
1. Supabase: full `pg_dump` **and** the JSON-lines export, stored outside git and outside the web root (PII).
2. Hostinger DB: phpMyAdmin *Export* of `u893466605_for_her` (empty or staging copy).
3. Uploads: zip of `/home/u893466605/for-her-uploads` (03 §4) plus file count.
4. Current production env var **names and values** noted securely (hPanel is the source; values never in chat/git).
5. hPanel → *Backups* snapshot of the website, if the plan offers it **[UNVERIFIED]**.
6. Note the exact commit currently deployed (`bcd40e5` or later) from the hPanel deployment history.

## 2. Write freeze 🔒
The live (old) app cannot be put into maintenance mode without changing and redeploying it, so use one of these (decide in advance):
- **a. Stop the Node app in hPanel** for the window (site is down — a complete freeze), if hPanel offers stop/disable **[UNVERIFIED]**. Announce downtime to customers.
- **b. No stop available:** keep the site up and rely on the consistency check — record Supabase `count(*)`/`max(created_at)` for `orders`, `profiles`, `carts`, `wishlists`, `admin_audit_log` **before** and **after** the export; if anything changed, repeat the export. Orders placed between the final export and the switch would be lost, so keep that gap to minutes and look at Supabase for new orders right before switching (re-enter any manually through the admin's manual order feature of the new app).
Never claim `--writes-frozen` unless (a) or the check in (b) supports it.

## 3. Final synchronisation
1. Fresh export (05 §5.2) → new folder; note counts.
2. Reset the Hostinger DB to empty + schema (05 §6).
3. `import-production.mjs` plan → rehearse → 🔒 execute. Abort on any message other than a clean commit.
4. Compare, in writing: 21 table counts vs. the export; the 9 money sums (the tool prints both sides); relationship/orphan result (26 FKs); sample 10 recent orders against Supabase by eye (totals, items, status); `Accessories`/`Accessories ` still two rows; image URLs all begin `https://forher-272.com/uploads/`.
5. **Continue only if every critical comparison matches.** Otherwise: leave the site on Supabase, fix, retry in another window.

## 4. Switch the existing website 🔒
1. Env first: in hPanel add `DATABASE_URL` (or `DB_*`) and optionally `DB_POOL_SIZE`; keep every other variable, including Supabase ones (02 §3). Check `UPLOAD_DIR` and `NEXT_PUBLIC_SITE_URL` are exactly as before.
2. Deploy the migration branch to the **existing** app: either change the app's connected branch to `mariadb-migration` in hPanel (preferred — `main` is not touched, rollback = switch the branch back) or merge to the production branch **[APPROVAL]**. Node 22.
3. Wait for build + start; read the build/runtime log for errors (no credentials appear in app logs [LOCAL-tested]).
4. Smoke test immediately (08 §C): home, product with Arabic/emoji name, an old image URL, customer login, add to cart, **one real test order** (then cancel/delete it via admin), admin login + dashboard, admin image upload/delete on a *test* product (03 §2 #7–8), cron endpoint with the bearer secret.
5. Lift the freeze / restart the app if it was stopped. Do **not** touch DNS, Supabase or `UPLOAD_DIR`.
6. Monitor for 2 h, then daily for 14 days: error logs, `SHOW PROCESSLIST` / connection count (phpMyAdmin), order flow, Meta events delivered.

## 5. Checkpoints and go/no-go
| When | Check | If it fails |
|---|---|---|
| T+0 | app starts, DB connects, pool settings applied | immediate rollback (07 §A, no new data lost) |
| T+15 min | smoke test passes | rollback (07 §A) |
| first real customer order | appears in admin, confirmation page OK | before it exists rollback is lossless; after it, prefer fix-forward (07 §B) |
| T+2 h / T+24 h | no 500s, connections far below 75, uploads work | decide fix-forward vs. rollback with the 07 rules |

## 6. After success (not before) 🔒
Keep Supabase live and its variables set for **at least 14 days**; take a final Supabase backup; only then (and only with a separate approval) consider pausing — not deleting — the project and removing the obsolete variables (02 §2). Nothing is disabled immediately.
