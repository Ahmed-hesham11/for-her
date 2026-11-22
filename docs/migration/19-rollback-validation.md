# 19 — Rollback Validation

## Conclusion
**[COMPLETED]**: safe strategy and existing operational rollback documentation were reviewed.

**[NOT COMPLETED]**: lossless reverse reconciliation MariaDB → PostgreSQL was not implemented or tested. It is not safe to build a generic one-off synchronizer from the current evidence without a restorable isolated PostgreSQL source and a versioned write/conflict model.

## Recommended strategy
### A. Preferred before MariaDB accepts writes
- Keep the old deployment/Hostinger environment usable.
- Freeze writes and complete the MariaDB import/smoke test.
- Before unfreezing, rollback to `bcd40e5` with the original Supabase variables.
- This is lossless for data that existed at the cutover snapshot.

### B. After MariaDB accepts real writes
- Prefer fix-forward once real orders exist.
- Freeze writes before any rollback decision.
- Export all post-cutover writes and supporting relationships.
- Restore the old app only if the owner accepts manual re-entry and reconciliation.
- Reconcile orders, order items, profiles, coupon counters, stock, products, carts, wishlists and uploaded media manually or through a separately approved, narrowly scoped tool.

### C. Reverse reconciliation
Not recommended as an immediate cutover mechanism. Any implementation must use two isolated databases, preserve UUID and sequence values, dependency ordering, inserts/updates/deletes, timestamp conflict checks, dry-run mode, explicit `--execute`, transaction rollback, conflict abort behavior and financial/count validation.

## Local test outcome
- Docker MariaDB 11.8.9: available and tested.
- Isolated PostgreSQL 17: container available, but the existing Supabase custom-format dump restore requires role/policy/stub handling and did not complete in this pass.
- The realistic local reconciliation scenario (post-cutover orders, registrations, profile updates, product/stock changes, coupon usage and order items) was therefore **not claimed or falsely reported**.

## Operational safety
A maintenance/freeze strategy is required until reverse reconciliation is specified, reviewed and independently tested. Never switch back to Supabase while MariaDB has unsafely reconciled writes.
