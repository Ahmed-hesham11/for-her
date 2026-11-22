# 03 — Image storage verification (no SSH)

Legend as in 01. **No image file was read, moved, renamed, overwritten or deleted by any work so far.** Existing images stay where they are.

## 1. How the application maps URLs to files — [LOCAL, from code]
- Public URL `https://forher-272.com/uploads/<folder>/<file>` is served by `app/uploads/[...path]/route.ts`, which reads `<UPLOAD_DIR>/<folder>/<file>`. Path traversal is blocked (`resolveUploadPath` rejects anything resolving outside `UPLOAD_DIR`; covered by a test).
- Uploads: `app/api/admin/upload/route.ts` (admin-only, folder allow-list, MIME/extension check, size limit) writes `<UPLOAD_DIR>/<folder>/<uuid>.<ext>` and returns `${NEXT_PUBLIC_SITE_URL}/uploads/<folder>/<file>`.
- **Deletion (existing behaviour, preserved):** when an admin removes an image from a product/category, `lib/admin/actions.ts` deletes the file from `UPLOAD_DIR` **only if no row in the database still references that URL**. This is why staging must never share the production `UPLOAD_DIR` (02 §4).
- Database image columns are stored as **absolute URLs with the production origin**, 12,903 distinct URLs under `https://forher-272.com/uploads/` (13,235 references; 0 other hosts) — computed from the 2026-11-20 export with `scripts/deployment/image-audit.mjs --urls-only`. They are imported unchanged: no `REPLACE()` is run and none is needed while the domain stays.

## 2. Checks and how to do them without SSH
| # | Check | How | Status |
|---|---|---|---|
| 1 | Folder exists at `/home/u893466605/for-her-uploads` | hPanel → Files → File Manager (navigate to home directory) | [OWNER] stated; **[UNVERIFIED]** by me |
| 2 | Folder is **outside** the GitHub deployment directory | File Manager: confirm it is a sibling of `domains/`, not inside `public_html/` or `hbuilds/` | **[UNVERIFIED]** — documented that `public_html/hbuilds` are overwritten on deploy [DOCS]; the stated path is outside them |
| 3 | Deployments do not touch it | Redeploy a staging build and confirm the folder's file count/last-modified are unchanged | **[UNVERIFIED]** |
| 4 | Read: URLs resolve | Open 5–10 existing image URLs from different folders in a browser (products, categories, a video); all must load | [UNVERIFIED] |
| 5 | URL → file mapping | pick 3 URLs, locate `<folder>/<file>` in File Manager | [UNVERIFIED] |
| 6 | Reference vs. disk reconciliation (all 12,903) | see §3 | [UNVERIFIED] — tool built and tested on synthetic data |
| 7 | Write: new upload works | after cutover, admin uploads **one test image** to a **test product that you create**; confirm the file appears in the folder and the URL loads | [UNVERIFIED] |
| 8 | Delete behaviour | remove **only that test image** from the test product; confirm only that file disappears; then delete the test product | [UNVERIFIED] |
| 9 | Permissions | #7 and #8 passing proves the Node process can write/delete; if #7 fails with 500, fix folder permissions in File Manager (do **not** relocate files) | [UNVERIFIED] |
Never run #7/#8 on real products. Never use "delete" in File Manager on this folder.

## 3. Reference-vs-disk audit (read-only, offline)
`scripts/deployment/image-audit.mjs` reads the JSON-lines export (no DB connection, no network) and compares every referenced URL with a **local copy** of the uploads folder; it never writes or deletes anything in that folder.
1. hPanel → File Manager → right-click `for-her-uploads` → *Compress* to a zip (creates one extra zip file beside the folder; delete that zip afterwards — it is the only file you add, and it is outside the folder's contents if you compress from the parent). Download it.
2. Extract into a **new empty folder** on your PC (e.g. `C:\forher-audit\uploads`).
3. `node scripts/deployment/image-audit.mjs --export-dir=C:\forher-backup\export_YYYYMMDD --uploads-dir=C:\forher-audit\uploads --report=C:\forher-audit\report.json`
4. Output: found / missing / unsafe counts, first missing URLs, number of unreferenced files (informational only). Exit code 1 if anything is missing.
The zip contains customers' product photos only (no PII), but keep the folder private. If the folder is too large to compress, audit per sub-folder (`products`, `categories`) or use browser spot checks (#4) plus a few hundred sampled `HEAD` requests.
Tested here only against synthetic files: **real files were never inspected** — the result for production is open.

## 4. Backup
Before cutover: the same zip is the file-level backup of `UPLOAD_DIR` (also keeps `hPanel → Backups` if the plan provides it **[UNVERIFIED]**). Store outside the web root and outside git.

## 5. Decision flags
- A new image directory is **not** needed or proposed. Staging uses an isolated throw-away folder (02 §4); if you want a persistent staging folder on Hostinger it must be a new directory — **[APPROVAL]**.
- If the audit shows missing files, they are reported, **not** repaired; DB URLs stay untouched.
