# FOR HER

Storefront and admin dashboard for a women's fashion e-commerce brand, built with Next.js (App Router) and MariaDB.

## Tech stack

- **Framework:** Next.js 15 (App Router), React 19, TypeScript
- **Styling:** Tailwind CSS 4
- **Database:** MariaDB 11.x (InnoDB, utf8mb4) through `mysql2` (`lib/db`, `lib/services`, `lib/admin`)
- **Images/videos:** server disk (`UPLOAD_DIR`), served from `/uploads/*`
- **Auth:** Custom session-based auth (bcrypt password hashing with transparent legacy Argon2 migration, hashed session tokens stored in a `sessions` table)
- **i18n:** Built-in English/Arabic locale switching with RTL support

## Requirements

- Node.js 20+ (22 targeted for Hostinger; verify on the host)
- A MariaDB database with the schema from `db/mariadb/001_schema.sql` (`002_triggers.sql` is optional; the app works without triggers)

## Environment variables

Copy `.env.example` to `.env.local` and fill it in:

```bash
cp .env.example .env.local
```

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | `mysql://USER:PASS@HOST:PORT/DB` (URL-encode special characters), or use `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME` |
| `DB_POOL_SIZE` | Connections per Node process (default 4; total = processes x pool size, must stay under the host's `max_user_connections`) |
| `NEXT_PUBLIC_SITE_URL` | Public site URL |
| `UPLOAD_DIR` | Persistent folder for uploaded images/videos, outside the deploy directory |
| `META_*` | Meta Pixel / Conversions API settings (see `.env.example`) |

## Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Tests and checks

`scripts/run-all-checks.sh` runs type-check, ESLint, production build and the full test suite against a **local** Docker MariaDB (container `forher-mariadb-test`). Browser E2E: `E2E_MYSQL_URL=... npx playwright test`. Never point these at a production database.

## Database

The MariaDB schema lives in `db/mariadb/001_schema.sql`. Migration tooling and the full audit trail are in `scripts/migration/` and `docs/migration/`. `supabase/migrations/` is the **historical** Postgres history, kept for reference only; nothing in the running application reads it.

## Production build

```bash
npm run build
npm run start
```

## Deployment notes

- Do not deploy before working through `docs/deployment/` (01 compatibility … 08 checklist). The site deploys from GitHub: **never push migration work to the production branch** before the approved cutover; use a separate branch.
- `middleware.ts` is only a cookie-presence gate; admin pages, actions and API routes verify session and role in the database (`requireAdmin`).
- Product/category/order images and videos are stored on the server's disk. Set `UPLOAD_DIR` to a persistent folder outside the deploy directory (e.g. `/var/www/for-her-uploads`) and `NEXT_PUBLIC_SITE_URL` to the site's public URL. Files are served from `/uploads/*`. Back this folder up, and if nginx fronts the app set `client_max_body_size 200m;`.
