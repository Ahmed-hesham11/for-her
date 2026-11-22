# 14 — Final audit (2026-11-20)

Local only. Nothing deployed, committed or pushed; no production system touched.

## Changes in this audit pass
- `README.md`: rewritten for MariaDB (was still describing Supabase env vars/migrations).
- `lib/auth/login-throttle.ts` (new) + `app/api/auth/login/route.ts`: 10 failed logins per phone per 15 min → HTTP 429; success clears. Per-process memory (no schema change). Closes the "no login throttling" gap from doc 13. Tests: `tests/login-throttle.test.ts`.
- This document.

## Verification run (executed, final tree)
| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| ESLint | clean |
| `next build` | succeeds |
| `npm test` (unit, MariaDB integration, services, API/auth/IDOR/security, meta outbox, perf) | 229 tests, 229 pass, 0 fail, 0 skipped |
| Playwright E2E (production build, local MariaDB) | 9/9 pass |

Local data checks on `forher_dev`: 21 tables; categories `Accessories` and `Accessories ` both present; `suppliers.phone` = VARCHAR(255); `purchases`/`purchase_items` empty. Runtime Supabase references: none (guarded by `tests/no-supabase.test.ts`); `supabase/migrations/` and docs kept as history.

## Still not done / needs owner
- **Hostinger, unverified:** DB host/port, InnoDB, real `sql_mode`, Node 22 + Next 15.5 on Unlimited Web Hosting, process model and `max_user_connections` (75) vs pool × processes, whether `SET SESSION transaction_isolation` is permitted, persistent `UPLOAD_DIR`, existing uploaded files, cron.
- Not implemented (not in original either): CSRF tokens beyond SameSite/origin checks, upload content sniffing, password reset (no flow exists), payment gateway (none; orders are cash on delivery), distributed login throttle.
- Real Meta CAPI traffic untested.
- Hard stock rejection is not the live business rule (stock floors at 0); ported as-is.

## Next steps before production
1. Verify the Hostinger items above on staging (`SELECT @@sql_mode, @@version, @@max_connections; SHOW ENGINES;`).
2. Staging import and smoke tests per doc 13 §8.
3. Freeze window, final export/import, count/sum comparison with doc 08.
4. Review the diff and approve the commit; deploy only after that.
