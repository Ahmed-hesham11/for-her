# Delta-sync rehearsal report (isolated scratch database)

Date: 2026-11-22. Approval scope: **only** the isolated scratch-database rehearsal. Supabase was only **read**, the Hostinger production database was only **read** (one read-only dump used as the rehearsal seed, plus read-only comparisons) and **never written**. Nothing was frozen, backed up as part of an apply, committed, pushed, merged, deployed, or changed in DNS or environment variables, and the site was not opened to customers.

Raw reports (primary keys and column names only; no personal cell values): `C:\forher-backup\rehearsal_reports\` (files named in §3).

## 1. Pre-conditions (all verified before any write)

| Requirement | Result |
|---|---|
| Stop dev servers on 3000/3210 **if connected to Hostinger** | `:3210` and the `0.0.0.0:3000` server (pid 620) hold connections only to the **local** DB `127.0.0.1:3307`; left running. The `127.0.0.1:3000` server loaded this repo's `.env.local` (Hostinger URL) so I could not prove it would not use it: **stopped** (pid 21076). ⚠ **A new `next dev --hostname 127.0.0.1 --port 3000` was respawned at 13:08 local by an external `cmd /c` launcher (not this session, I did not kill it again).** It has no Hostinger connection and produced no write, but it still reads `.env.local`: please stop it or remove `DATABASE_URL` from `.env.local` before any production step. |
| No other local process/agent writing to Hostinger | `SHOW PROCESSLIST` shows only my own session (before and after); Hostinger's latest write timestamp is still **09:04:27Z** (my earlier cleanup); no established connection to port 3306 from this PC. |
| Isolated scratch target | Docker container `forher-mariadb-test` (`dd0062c684c0`, MariaDB 11.8.9, **127.0.0.1:3307 loopback only**), new databases `forher_rehearsal_1122` and `forher_rehearsal_1122_demo`, new user `rehearsal` whose grants are limited to those two databases (verified with `SHOW GRANTS`). The tool additionally **refuses** the production DB name, non-loopback hosts and any database whose name differs from `--expect-db` (all three refusals tested). |
| Main Hostinger DB not the target | Correct; it was only the source of a read-only seed dump. |

## 2. Inputs

- **Seed:** read-only `mariadb-dump --single-transaction` of Hostinger (`rehearsal_seed_hostinger_20261122-130816.sql`, 9.36 MB, 21 tables, 0 triggers, 26 FKs), restored into both scratch DBs. Both were proven **identical to Hostinger** (21 tables: counts and `CHECKSUM TABLE`), i.e. they contain the 148 defective rows, the orphans and the extra rows exactly as production does.
- **Supabase export: NOT freshly re-exported, and why.** Three complete export attempts (13:10–13:20 local) failed with `SSL connection has been closed unexpectedly` on the `products` stream (the export tool correctly published nothing). Diagnosis: a 500-row chunk of `products` takes ~40 s (about **12 KB/s**) and a full stream is dropped after ~140 s, so this network link currently cannot deliver the 2.4 MB `products` or the 6.8 MB audit-log stream; it is not a data problem (largest row 2.3 KB). I therefore used the **most recent complete, manifest-verified export `export_plan_20261122-111101`** (exported 09:11:01Z–09:12:17Z). Supabase has drifted since then, measured by read-only counts: **profiles +7, sessions +7, carts +7, cart_items +14, wishlists +3**; orders, products, audit log, outbox, coupons, suppliers and the other tables are **unchanged**. The mechanics tested are unaffected, but the exact counts will differ at the real freeze (e.g. 16 missing profiles instead of 9). **A fresh export during the freeze window requires a faster/stabler connection than this one** (new risk R11).

## 3. What was run and what happened

| # | Run (report file) | Result |
|---|---|---|
| 0 | Safety refusals | Production DB name refused; wrong `--expect-db` refused; both before any query |
| 1 | PLAN on scratch (`01_plan.json`) | Insert: profiles **9**, products **20**, orders **4**, admin_audit_log **2**. Repair: profiles 1, supplier_products 19, order_items 6, admin_audit_log 38, meta_event_outbox 4 (= **68**, not 69 as in the cutover plan; the 69th was the timestamp-only supplier product, see C5). Delete: cart_items **1**. **Held: 4** business conflicts. Sessions excluded. |
| 2 | Failure injection after 40 writes (`02_failure_injection.json`) | Aborted and rolled back; scratch **still identical to Hostinger** (21 tables, counts + checksums). |
| 3a | Apply + verify, rollback (`03a_first_attempt_FAILED…json`) | **Verification FAILED and rolled back: the tool had a bug.** Repairing `supplier_products.supplier_sku` fired `updated_at … ON UPDATE CURRENT_TIMESTAMP` and silently changed `updated_at` on 19 rows. All other checks had passed; the row-level compare caught it (19 unexpected differences). |
| 3 | Same, after the fix (`03_apply_rollback_nodelete.json`) | Fix: every UPDATE now assigns `updated_at` explicitly to the source value. Re-run: **20/20 checks passed**, 0 unexpected differences, rolled back (103 writes, 3.6 s). |
| 4 | **Apply + commit + deletes on scratch** (`04_apply_commit.json`) | **Committed**, 104 write statements (1 delete, 35 inserts, 68 repairs), 3.8 s, 20/20 checks. |
| 5 | Independent comparison with a *separate* tool (`05_independent_compare.json`, `compare-supabase-hostinger.mjs`) | Every table matches the export row-for-row **except**: the 4 held conflicts and the excluded sessions (§5). |
| 6/7 | Repeat: plan and apply+commit again (`06_…`, `07_…`) | Delta is empty (0 inserts, 0 repairs, 0 deletes, only the same 4 held); **0 write statements**, 20/20 checks. **Idempotent.** |
| 8/9 | Second scratch DB with a decisions file that approves the 4 held rows as "source wins" (`08_…`, `09_…`, `decisions_MECHANISM_DEMO_ONLY.json`) | Committed, 108 writes, 20/20 checks; the independent compare shows **0 differences in all 20 synced tables** (only excluded sessions differ). **This only demonstrates the decision mechanism; it is NOT a business decision and says nothing about which value is right.** |
| 10 | Hostinger production after everything (`10_hostinger_after_rehearsal_compare.json`) | Identical to its pre-rehearsal state (same missing/extra/changed key sets in all 21 tables); latest write still 09:04:27Z. |

### Verification performed inside every apply transaction (20 checks, all passed in runs 3–8)
Row-level compare (only held conflicts may remain); no triggers; **0 orphans across all 26 foreign keys** (the 5 orphan sets of the 148 rows are resolved by inserting the 9 profiles, 20 products and 4 orders); row counts equal the source for the 20 synced tables; exact sums (cents) for `orders.total_amount/subtotal/discount/shipping_fee`, `order_items.total_price/unit_cost`, `products.selling_price/purchase_price`, `supplier_products.purchase_price` (rows outside the held conflicts); total stock = 1,963 = source; no negative stock; every order: subtotal = Σ items and total = subtotal − discount + shipping; **no text `'null'` and no zero-date in any text/datetime column of all 21 tables**; Meta outbox status distribution equals the source; `orders` AUTO_INCREMENT 349 > max order_number 346; sessions neither read nor written by any delta statement.

## 4. How the specific items behaved

- **Missing rows:** 9 profiles, 20 products, 4 orders (#343–346) and 2 audit rows were inserted, parents first, all with strict SQL mode and FK checks on.
- **The 148 previously inserted rows:** none was re-inserted. The defective ones were repaired by primary key (68 rows: `'null'` text → NULL, zero-date → NULL) with a guard on the exact old value (`CAST(col AS CHAR) <=> old`) and `affectedRows = 1` for every statement; the rest were left alone. Orphans disappeared when their parents were inserted.
- **Deletion:** the Hostinger-only cart item (`bc0e8020-…`) was deleted **only because the rehearsal ran with `--allow-delete`**; without that flag it is reported and kept. Whether production may delete it is still decision D4.
- **Sessions:** excluded by rule; the scratch still holds its 1 original Hostinger-only session, untouched, and none of the 883 source sessions was loaded.
- **Business conflicts:** never auto-applied (see §5).
- **No trigger/outbox side effects:** the target has 0 triggers, so inserting 4 historical orders enqueued nothing; outbox rows came from the export verbatim (all `sent`).
- **Foreign-key dependency order and rollback:** proven by runs 2, 3a (a real failure rolled back cleanly) and 3.

## 5. Remaining differences after the committed rehearsal (run 4, confirmed by the independent compare)

All four are **unresolved business decisions: the tool did not and I did not choose a value.**

| Table / primary key | Column | Supabase (source) | Hostinger copy | Question for you |
|---|---|---|---|---|
| `products` `ea2abdd8-c210-43b8-8958-717315dd7ed8` | `selling_price` | 1000.00 | 650.00 | Which price is intended? (no audit-log entry and unchanged `updated_at` in Supabase, so I cannot tell who changed it) |
| `products` `8c4318fd-4f15-4da4-a0d6-177460f74b59` | `is_active` | false (inactive) | true (active) | Should this product be hidden? (Supabase audit: an admin update at 2026-11-22 00:01Z) |
| `coupons` `7488cee4-e701-4d0a-a66b-92c0479e10c3` (code RORO) | `used_count` | 95 | 93 | Which usage count is right? (also decide how the 4 newly inserted orders relate to it; inserting orders does not change the counter) |
| `supplier_products` `50428d61-da55-4ae2-9232-aafb64d71829` | `updated_at` only | 2026-11-21 22:57:06.981 | 2026-11-01 14:40:16.711 | Metadata-only change (a "C5" item I had not listed before); accept the source value? |

Everything else: **0 missing, 0 extra, 0 changed** in all 20 synced tables. `sessions` differs by design (883 source sessions not loaded; 1 Hostinger-only session kept).

## 6. Is the process repeatable and safe?

**Repeatable: yes.** A second run is a no-op (0 writes, same 4 held items); the delta is recomputed from the export each time; the failure-injection and a genuinely failing verification (run 3a) both left the target unchanged.

**Safe on the scratch: yes, with one caveat that this rehearsal itself exposed and fixed:** `ON UPDATE CURRENT_TIMESTAMP` columns change on any UPDATE; production code paths that touch rows (including any manual repair) must set `updated_at` explicitly. The verification stage is what caught it, so **no production run may skip or weaken the post-write verification**.

**Not yet proven (limits of this rehearsal):**
1. It ran on a MariaDB 11.8.9 container, not on Hostinger itself (same engine version, same schema dump, but Hostinger's `sql_mode`, privileges and latency are different; the tool forces strict mode, and Hostinger is non-strict by default).
2. It used a 09:11Z export, not a fresh/frozen one, and the Hostinger copy was a snapshot of 11:09Z. Real cutover numbers will be larger (new customers every hour).
3. Fresh export reliability on the current network is **not** proven (R11).
4. Concurrency with live writers was not tested (by design: the cutover is frozen and single-writer).
5. The tool is a rehearsal build that refuses the production database; running it on production needs a reviewed code change, plus every approval in the cutover plan.
6. Insert/repair of the 7 newly arrived profiles, carts, wishlists and cart items (drift since 09:11Z) was not exercised.

## 7. Artifacts and state left behind

- **Tools added (repo, uncommitted):** `scripts/migration/delta-sync.mjs` (key-based delta sync, rehearsal build), `scripts/migration/compare-supabase-hostinger.mjs` (read-only comparator). Neither connects to production unless pointed at it; delta-sync refuses it.
- **Scratch databases left in place for your review:** `forher_rehearsal_1122` (hold-conflicts state) and `forher_rehearsal_1122_demo` (all-source-wins demo) on the local container, plus user `rehearsal` and its password file in the session scratchpad. Nothing else was created. They can be dropped with a single `DROP DATABASE` each when you no longer need them (I did not drop anything).
- **Evidence:** `C:\forher-backup\rehearsal_reports\*.json`, the seed dump and the 09:11Z export (kept; no historical evidence was removed).
- **Supabase and Hostinger production:** read-only use only; Hostinger identical before and after (run 10).

## 8. Next steps (each needs your explicit approval; none was started)

1. Decide the 4 business items in §5 and D1–D10 of `final-cutover-plan.md`; stop the respawned `127.0.0.1:3000` dev server or remove `DATABASE_URL` from `.env.local`.
2. Fix F9 (`fetchProductById` returns 404 on DB errors) and add pool resilience for the 20 s `wait_timeout`.
3. Solve fresh-export reliability (stabler/faster connection, or run the export from a cloud runner; the export tool is all-or-nothing by design).
4. Optionally repeat this rehearsal with a truly fresh export and on a Hostinger scratch DB (hPanel), then request approval for the freeze window.
