#!/bin/bash
# Apply STAGE141 on a throwaway local database, run assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage141_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null
# applying twice must fail loudly, not silently
if q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null 2>&1; then echo "re-apply should be refused" >&2; exit 1; fi
q -f "$ROOT/scripts/stage141-isolated-assertions.sql" 2>&1 | grep -E "PASS|result|ERROR|STAGE141" 
q -f "$ROOT/STAGE141_FREE_READING_ROLLBACK.sql" >/dev/null
left="$(q -tA -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE '%reading%'")"
tabs="$(q -tA -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'reading\\_%'")"
books="$(q -tA -c "SELECT count(*) FROM public.books")"
[[ "$left" == 0 && "$tabs" == 0 && "$books" -ge 50 ]] || { echo "rollback incomplete: funcs=$left tables=$tabs books=$books" >&2; exit 1; }
q -f "$ROOT/STAGE141_FREE_READING.sql" >/dev/null
echo "STAGE141 isolated postgres: PASS (apply, assertions, rollback leaves 0 reading objects and $books books, re-apply)"
