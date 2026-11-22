#!/bin/bash
# Runs every local check against LOCAL Docker MariaDB only: type-check, lint, production build, the full unit/integration/API/security/perf suite.
# Browser E2E is separate: E2E_MYSQL_URL=... npx playwright test
# Usage: scripts/run-all-checks.sh   (container forher-mariadb-test must be running; databases forher_app_test and forher_dev must exist)
set -uo pipefail
cd "$(dirname "$0")/.."
PW=$(docker exec forher-mariadb-test sh -c 'printf %s "$MARIADB_ROOT_PASSWORD"')
ENC=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$PW")
export TEST_MYSQL_URL="mysql://root:$ENC@127.0.0.1:3307/forher_app_test"
export PERF_MYSQL_URL="mysql://root:$ENC@127.0.0.1:3307/forher_dev"
export DATABASE_URL="$TEST_MYSQL_URL"
# `next start`/`next dev` load .env.local, which may hold the REAL Meta token. An empty value set here wins over the file,
# so no test or E2E order can ever be sent to Meta. (tests/test-isolation.test.ts guards this.)
export META_CAPI_ACCESS_TOKEN="" META_CAPI_TEST_EVENT_CODE=""
echo "== tsc";    npx tsc --noEmit --incremental false -p . && echo TSC_OK
echo "== eslint"; npx eslint . && echo ESLINT_OK
echo "== build";  npx next build 2>&1 | grep -E "Compiled|Failed|rror" ; echo BUILD_EXIT=${PIPESTATUS[0]}
echo "== tests";  npm test 2>&1 | grep -E "^ℹ (tests|suites|pass|fail|cancelled|skipped)|^✖|^# PERF|EXIT"; echo TESTS_EXIT=${PIPESTATUS[0]}
