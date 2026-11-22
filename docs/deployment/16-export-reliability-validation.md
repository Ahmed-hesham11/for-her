# 16 — Export reliability validation

Date: 2026-11-21 · Branch `migration/mariadb-final-validation` · Nothing here touched Supabase, Hostinger or production data. All tests used a mock Docker or a **local throwaway PostgreSQL 17 container with fixture data**.

## 1. Starting point
When I opened `scripts/migration/export-supabase.sh` it had **already been reworked** (no `|| true`; exports to a hidden temp folder; a validator and a first manifest; a mock-Docker test script), so the `|| true` finding in doc 15 §1.3 was out of date. I reviewed that version against your ten requirements, found the gaps below, and closed them.

### Gaps found and fixed
| # | Gap in the existing version | Why it mattered | Fix |
|---|---|---|---|
| G1 | **No source row-count check.** The validator only checked that each line parsed. | A file cut off at a line boundary (e.g. Docker killed mid-table) looked valid. | `export-table.sql` now also writes the table's row count from the **same snapshot** (`REPEATABLE READ`); the validator requires `lines == source count`. |
| G2 | **Nothing detected writes during the export.** Tables are exported one after another. | If the site was not really frozen, the export is internally inconsistent. | After the last table all 21 counts are re-read; any change rejects the export ("writes were not frozen"). |
| G3 | **Manifest was thin** (no start time, no source counts, no per-file time). | Hard to prove completeness later. | Manifest v2: `exportStartedUtc`, `exportFinishedUtc`, `totalRows`, per table `sizeBytes`, `rowCount`, `sourceRowCount`, `recountAfterExport`, `modifiedUtc`, `sha256`. |
| G4 | **`import-production.mjs` never looked at the manifest.** | A partial, edited or hand-made export could still be imported. | The import tool now verifies the manifest (status, 21 tables, sizes, row counts, SHA-256) **before any database connection** and refuses (exit 2) otherwise. This only adds a check; no existing guard was weakened. |
| G5 | **A signal could end the script with exit 0.** A single `cleanup` trap ended with `exit "$?"`, which can be 0 inside a signal handler. | An interrupted export might be reported as success. | Separate traps: SIGHUP/SIGINT/SIGTERM exit **129 / 130 / 143**; temp files are removed. |
| G6 | **Old and new files could mix.** The script wrote into whatever folder it was given. | A failed run could leave a previous export's files next to a new run. | The output folder must be **empty** (exit 2 otherwise). |
| G7 | **`--env-file` path broke real Docker on Windows.** The script converted the *mount* paths but not the env-file path, so `docker.exe` could not open `/tmp/...`. | Every real export on this PC would fail with exit 125. Mock tests could not see it. | The env file path is converted with `cygpath -w` too. Found only because a real-Docker test was run. |
| G8 | After publishing, nothing re-checked the **published** folder. | A publish error (disk full, antivirus) could leave a manifest over damaged files. | After the move the published folder is verified against the manifest; on failure the manifest is deleted and the script exits 1. |

## 2. How the export now behaves (your 10 requirements)
| # | Requirement | How it is met | Proof |
|---|---|---|---|
| 1 | Docker failures → non-zero | Each `docker run` status is checked; any failure exits 1 | mock `docker-fail`; real: server down |
| 2 | PostgreSQL failures → non-zero | `psql -f` with `ON_ERROR_STOP`; status checked | mock `psql-fail`; real: wrong password |
| 3 | Missing tables detected | SQL checks `pg_class` and `\quit 1`; the file must exist | real: renamed table; mock `missing-output` |
| 4 | Incomplete exports rejected | source count == lines; post-export recount; all 21 files | mock `truncated-file`, `no-count-file`, `writes-during-export`; real: write during export |
| 5 | Malformed JSONL rejected | every line must be a JSON **object** | mock `malformed-jsonl`, `not-json-object`; unit tests |
| 6 | Temp file first | everything goes into `.export-incomplete.XXXXXX` inside the output folder | mock tests assert nothing published after any failure |
| 7 | Publish only after success | 21 `.jsonl` moved only after validation; `manifest.json` moved **last**; published folder re-verified | tamper tests; interruption tests |
| 8 | All 21 tables verified | the table list is checked identical in the script, the manifest module and the import tool | `tests/export-reliability.test.ts` |
| 9 | Manifest with names, sizes, counts, timestamps, SHA-256 | see G3 | success tests |
| 10 | Incomplete never reported successful | no manifest ⇒ not an export; the import tool refuses without a verified manifest | `import-production` refusal test |

Operator rule: **an export is valid if and only if `manifest.json` exists and `node scripts/migration/validate-export.mjs --verify <dir>` prints `EXPORT VERIFIED`.** A leftover hidden `.export-incomplete.*` folder means an interrupted run; it is ignored by the import tool and should be deleted (it contains partial customer data).

## 3. Test results (all executed 2026-11-21)
| Suite | What it uses | Result |
|---|---|---|
| `scripts/migration/test-export-reliability.sh` | mock Docker (no PostgreSQL) | **23 / 23 pass** |
| `scripts/migration/test-export-real-postgres.sh` | real Docker + real `export-table.sql` + **local PostgreSQL 17 fixture** | **9 / 9 pass** |
| `tests/export-reliability.test.ts` (part of `npm test`) | offline | **11 / 11 pass** (includes running the mock suite) |

### Mock-Docker suite (23): scenarios
success (21 files + complete manifest, no stray files) · good export verifies · tamper: edited byte / truncated at a line / file deleted / manifest deleted / manifest marked partial / row appended (6, all detected) · failed Docker · failed psql · tool succeeds but writes nothing · malformed JSONL · lines that are not objects · writer dies after a partial file · **complete lines but fewer rows than the source snapshot** · missing count file · recount failed · **a table changed during the export** · missing/incomplete credentials · non-empty output folder (old file untouched) · **SIGTERM → 143 · SIGINT → 130** (no manifest, nothing published, temp removed) · **SIGKILL → 137** (no manifest, nothing published; a hidden temp folder may remain).

### Real-PostgreSQL suite (9): scenarios
The fixture is a throwaway `postgres:17` container with all 21 table names, 3 rows each (two tables empty) holding `numeric(12,2)`, `timestamptz`, `text[]`, `jsonb`, Arabic and emoji text and a value with a **trailing space**.
1. export succeeds through real Docker + psql (exit 0, manifest present) ✔
2. content exact: numerics as text (`123.40`, `99999999.99`), timestamps as UTC text (`2026-11-21 08:20:30.123` from `10:20:30.123+02`), Arabic + emoji, trailing space kept, NULLs, jsonb and arrays, empty tables export as empty files ✔
3. only the 21 `.jsonl` files and `manifest.json` are published ✔
4. the published folder re-verifies ✔
5. wrong password (real psql authentication failure) → exit 1, nothing published ✔
6. renamed table → real SQL guard fires, exit 1, names the table ✔
7. **a row inserted while the export ran** → detected (`profiles 3 → 4`), exit 1, nothing published ✔
8. same data, no write → succeeds again (proves 7 was a real detection) ✔
9. database server stopped → exit 1 ✔

The fixture container is removed by the test. (A container named `pg-export-fixture` that I did **not** create was running on this machine; I did not touch it.)

## 4. Limits — what this does not prove
- **Per-table snapshots, not one global snapshot.** Each table is consistent in itself and the post-export recount catches changes to row counts, but an in-place `UPDATE` that does not change a count (e.g. a price edit) while the export runs would **not** be detected. The real protection is the **write freeze** (doc 19 §2). Do not export while customers can write.
- Counts are compared, not contents. Content equality to the live database is checked later by the import tool (counts, 9 monetary sums, foreign keys, text) and, locally, by `scripts/migration/compare-local-full.mjs`.
- The fixture is synthetic. Supabase-specific behaviour (pooler mode, SSL, extensions) is **not tested**: the real export must use the **session-mode or direct** connection (the existing `.env.migration` uses the session pooler on port 5432); the transaction pooler would break `\gset` and the snapshot transaction.
- A hidden temp folder can remain after SIGKILL or a power cut; it is harmless to the import tool but holds partial PII.
- The image `postgres:17` is used for `psql`; it is a client here, so it need not match the Supabase server version.

## 5. Files
New: `scripts/migration/export-manifest.mjs`, `scripts/migration/test-export-real-postgres.sh`, `tests/export-reliability.test.ts`. Changed: `scripts/migration/export-supabase.sh`, `scripts/migration/export-table.sql`, `scripts/migration/validate-export.mjs`, `scripts/migration/test-export-reliability.sh`, `scripts/deployment/import-production.mjs` (manifest check only). Old exports (e.g. `C:\forher-backup\export_20261120`) have no manifest and **will be refused by the import tool**; they stay valid for the local comparison scripts. The production export will be made with this script.

Run them yourself: `bash scripts/migration/test-export-reliability.sh` (about 2 minutes) and `bash scripts/migration/test-export-real-postgres.sh` (about 3 minutes, needs Docker and the `postgres:17` image).
