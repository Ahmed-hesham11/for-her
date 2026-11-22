# Final migration readiness report (preparation phase)

Date: 2026-11-22. Scope of the approval: confirm the source-of-truth policy and the four business decisions, then **prepare only**. Nothing was written to Hostinger production or Supabase, nothing was frozen, no environment variable was changed, nothing was committed/pushed/merged/deployed, DNS was not touched, the site was not opened, Supabase was not retired. Production Hostinger is verified unchanged (latest write still 2026-11-22 09:04:27Z; `SHOW PROCESSLIST` shows only my read-only session; before/after comparisons identical).

## 1. Verdict

**The synchronization method is ready and proven on isolated scratch databases. The project is NOT yet ready to run on production**, because a few items listed in §6 are missing (mainly a reviewed production-enabled build of the sync tool, the F9 fix, and the day-of fresh export/rehearsal). **I am waiting for your separate approval before touching production.**

## 2. Approved policy and decisions (recorded in the cutover plan §0)

Supabase is the single source of truth and wins every business-data conflict: product `ea2abdd8-…` price **1000**; product `8c4318fd-…` **inactive**; coupon RORO `used_count` **95**; supplier product `50428d61-…` the **complete Supabase row including `updated_at`**. Sessions remain excluded. No values are invented; IDs are never reset; hashes are copied verbatim.

## 3. Fresh-export reliability: root cause and fix

| Finding | Evidence |
|---|---|
| **Root cause: the Supabase role has `statement_timeout = 2 min`.** A whole-table `SELECT` that streams for longer is cancelled; on this link (12–25 KB/s) `products` (2.4 MB) and the audit log (6.8 MB) always exceeded it. This, not the data, caused the three earlier failures. | `show statement_timeout` → `2min`; a standalone 900 s statement died at 125 s with "canceling statement due to statement timeout" |
| Secondary cause: connections are unreliable here (holder and workers saw `SSL error: unexpected eof` / connection reset after 1–4 min; the public IP also flaps) | two snapshot runs, 4.4 min and 51 s |
| **Fix:** new `scripts/migration/export-supabase-snapshot.mjs` (+ `export-chunk.sql`): chunked reads (every statement far below 2 min), per-chunk retry and automatic halving, same output files and manifest contract as `export-supabase.sh` (empty target dir, atomic publish, SHA-256 manifest written last, nothing published on any failure). Mode `snapshot` (held exported snapshot) and mode `verified` (before/after server-side fingerprint of all 21 tables; any change except sessions fails the export). | |
| **Tested:** injected 3 chunk failures → retried; killed snapshot holder → whole export aborted, nothing published, no leftover containers; verified mode: attempt 1 **refused** (a customer registered mid-export: profiles, carts, cart_items changed), attempt 2 **succeeded**: 21 tables, **33,939 rows**, 85 chunks, 13.6 MB, ~7 min, closing fingerprint equal, 0 drift afterwards; output **content-identical** to the previous export for every unchanged table (categories, suppliers, shipping_rates, product_sizes, orders, order_items, outbox, coupons, sku_backups; new tables only add new rows, none removed). | `export_fresh_20261122-140627/{manifest.json,snapshot-info.json}` |

Consistency statement: the final export must be taken **under the Supabase write freeze in `verified` mode** (equivalent to one snapshot because nothing can change; the fingerprints prove it) or in `snapshot` mode if the connection is stable at that time. A single-statement, 2-minute-limited stream is no longer used.

## 4. Delta-sync tool: verified for inserts, updates and deletions

`scripts/migration/delta-sync.mjs` (rehearsal build; **refuses the production database**), hardened this round: `--conflict-policy=source-wins` (updates the complete source row, including `updated_at`; every conflict is reported with its primary key and, for non-personal tables, both values), `--max-conflicts` (default 10) and `--max-deletes` (default 25) caps that abort before any write, `updated_at` always assigned explicitly (prevents the `ON UPDATE CURRENT_TIMESTAMP` bump found earlier).

Scenario test `scripts/migration/test-delta-sync.mjs` on a scratch DB seeded from Hostinger, after deliberately mutating it (deleted an order with items+outbox rows; deleted a product with colours/supplier products; tampered 4 business values; re-injected the `'null'` text and zero-date defects; added 9 target-only rows across profile, cart, category, product, colour, order, item, outbox, wishlist; kept a stray session): **19/19 checks pass** (`rehearsal_reports/delta_test/summary.json`): the hold policy reports without overwriting; the conflict cap aborts with all 21 table checksums unchanged; deletions need `--allow-delete` and then remove children before parents; missing parents are re-inserted before children; defects are repaired to real NULLs; sessions are untouched; the independent comparator shows 0 differences; a repeat run is a no-op (0 writes); 0 FK orphans.

## 5. Full rehearsal with the fresh export (isolated scratch DB `forher_rehearsal2_1122`)

Setup: local Docker MariaDB 11.8.9 (loopback), the Hostinger state restored from the read-only dump and **re-verified identical to production** (21 tables, counts + `CHECKSUM TABLE`) right before the run. (The container had exited when Docker restarted at 12:04Z; I restarted it and confirmed all scratch data was intact.)

| Step | Result |
|---|---|
| Plan | insert profiles 17, products 22, product_colors 3, supplier_products 2, carts 8, cart_items 18, wishlists 5, orders 4 (#343–346), admin_audit_log 21; repair 68 (the 148-row defects: profiles 1, supplier_products 19, order_items 6, admin_audit_log 38, outbox 4); delete cart_items 1 + wishlists 3 (removed by customers in Supabase); **resolved conflicts = exactly the 4 approved rows, no other** (shown with both values) |
| Failure injection after 40 writes | rolled back; scratch still identical to Hostinger |
| Apply + commit | **COMMITTED**, 176 write statements, **20/20 verification checks**: row-level equality, 0 triggers, **0 orphans across 26 FKs**, counts, exact sums of all 9 money columns, stock total, no negative stock, order arithmetic, **no `'null'` text / zero-dates in any column of the 21 tables**, outbox statuses, AUTO_INCREMENT > max order number |
| **Independent comparison against the same export** (separate tool) | **0 missing / 0 extra / 0 changed in all 20 synced tables.** Only `sessions` differs (891 source sessions deliberately not loaded; the 1 Hostinger-only session kept) |
| Repeat run | `PLAN insert {} repair {} delete [] approved 0`, **0 write statements**, 20/20 checks: **repeatable** |
| Production after all of this | unchanged |

## 6. What remains blocked / required before approval to run on production

1. **Production-enabled sync build** (currently refuses the production DB on purpose): add the `import-production.mjs`-style gates (`--confirm`, `--writes-frozen`, backup confirmations, export age) and have the diff reviewed. *Needs your approval to build.*
2. **F9** (`fetchProductById` returns a cached 404 on DB errors) and pool resilience for the 20 s `wait_timeout`, before go-live.
3. **Day-of repetition:** a brand-new frozen export and the same rehearsal immediately before the real apply (the delta changes hourly; today's numbers are in §5).
4. **Operational:** stop all other writers and remove `DATABASE_URL` from the shared `.env.local`; the operator IP is dynamic (re-allowlist right before the window); a Hostinger scratch DB for a last dress rehearsal if hPanel allows it; hPanel checks (Node 22, process count, upload path/permissions, env vars, maintenance mode).
5. **Untested:** U05 and the security/concurrency suites; behaviour on Hostinger itself (non-strict default `sql_mode`, latency) — the tool forces a strict session, but it has only run on a local MariaDB 11.8.9.
6. The MariaDB work is **uncommitted**; commit/merge/deploy are separate approvals.

## 7. Approvals I need from you (each separately; none is implied by this report)

(a) build and review the production-enabled sync gates; (b) the F9/pool code fixes; (c) the maintenance window and Supabase **freeze**; (d) the Hostinger **backup** and its restore test; (e) the final frozen export; (f) the production **apply** (COMMIT); (g) environment-variable changes; (h) commit/push/merge and **deployment**; (i) opening to customers; (j) retiring Supabase after ≥ 14 days.

## 8. Artifacts

Repository (uncommitted): `scripts/migration/export-supabase-snapshot.mjs`, `export-chunk.sql`, `delta-sync.mjs`, `compare-supabase-hostinger.mjs`, `test-delta-sync.mjs`; docs `final-cutover-plan.md` (§0, §9, §10 added), `rehearsal-report-20261122.md`, this report. Evidence outside git: `C:\forher-backup\export_fresh_20261122-140627\` (fresh export + `snapshot-info.json`), `rehearsal2_reports\` (plan, injection, commit, independent compare, repeat, production-vs-export), `rehearsal_reports\delta_test\`, earlier rehearsal reports and exports (kept). Scratch databases left in the local container for your review: `forher_rehearsal_1122`, `_demo`, `forher_rehearsal2_1122`, `forher_deltatest`, user `rehearsal`.
