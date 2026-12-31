#!/bin/bash
# Stage 195 (cheaper reading list, shop list and admin authors) on a throwaway local database:
# the old functions answer every case, the migration is applied (twice) and must answer byte for byte the same,
# then it is rolled back and applied again. It also checks grants and that search no longer writes temporary files.
# Does not use production. Set PGHOST / PGPORT for a cluster that is not on the default port.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage195_$$"
CONN=(${PGHOST:+-h "$PGHOST"} ${PGPORT:+-p "$PGPORT"})
pg() { sudo -u postgres psql "${CONN[@]}" "$@"; }
cleanup() { pg -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
pg -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { pg -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f - < "$ROOT/scripts/stage195-isolated-fixture.sql" >/dev/null

q -f - < "$ROOT/scripts/stage195-isolated-cases.sql" >/dev/null
run() { q -c "INSERT INTO check195.answers SELECT '$1', c.n, check195.ask(c.q) FROM check195.cases c" >/dev/null
        q -c "INSERT INTO check195.answers SELECT '$1', -1, public.reading_public_editions()::text UNION ALL SELECT '$1', -2, public.reading_admin_authors()::text" >/dev/null; }
same() { local bad; bad="$(q -tA -c "SELECT count(*) FROM check195.answers a FULL JOIN check195.answers b ON b.run='$2' AND a.n=b.n WHERE a.run='$1' AND a.answer IS DISTINCT FROM b.answer")"
         [[ "$bad" == "0" ]] || { echo "FAIL: $bad answers differ between $1 and $2" >&2; exit 1; }; }
shape() { q -tA -c "SELECT string_agg(x, E'\n' ORDER BY x) FROM (
  SELECT 'f:' || p.oid::regprocedure::text || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-') || ':' || prosecdef || ':' || provolatile::text AS x
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 'i:' || indexdef FROM pg_indexes WHERE schemaname = 'public') s"; }
temps() { q -tA -c "SELECT pg_sleep(1.1)" >/dev/null; q -tA -c "SELECT pg_stat_clear_snapshot(); SELECT temp_files FROM pg_stat_database WHERE datname = current_database()" | tail -1; }
searches() { for i in 1 2 3; do q -c "SET work_mem = '1MB'; SELECT public.query_public_book_catalog('{\"search\":\"تارىخ\",\"sort\":\"relevance\"}'); SELECT public.query_public_book_catalog('{}')" >/dev/null; done; }

before_shape="$(shape)"
run old
t0="$(temps)"; searches; t1="$(temps)"

q -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null
q -c "SET client_min_messages = warning" -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null   # a second apply is harmless
run new
same old new
t2="$(temps)"; searches; t3="$(temps)"
[[ "$t1" -gt "$t0" ]] || { echo "FAIL: the old search should write temporary files with 1MB work_mem ($t0 -> $t1)" >&2; exit 1; }
[[ "$t3" == "$t2" ]] || { echo "FAIL: the new search wrote temporary files ($t2 -> $t3)" >&2; exit 1; }
after_shape="$(shape)"
[[ "$(grep -c '^i:' <<<"$before_shape")" == "$(( $(grep -c '^i:' <<<"$after_shape") + 5 ))" ]] || { echo "FAIL: expected five indexes fewer" >&2; exit 1; }
# same owners' grants, settings and security on every function; only the three bodies differ
diff <(grep '^f:' <<<"$before_shape" | awk -F: '{OFS=":"; $3=""; print}') <(grep '^f:' <<<"$after_shape" | awk -F: '{OFS=":"; $3=""; print}') >/dev/null \
  || { echo "FAIL: grants or settings changed" >&2; exit 1; }

q -f - < "$ROOT/STAGE195_DB_IO_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before_shape" ]] || { echo "FAIL: rollback does not restore the old shape" >&2; exit 1; }
run rolled
same old rolled
q -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null
run again
same old again
# the guard: a function someone changed since is never overwritten
q -c "CREATE OR REPLACE FUNCTION public.reading_public_editions() RETURNS jsonb LANGUAGE sql STABLE AS 'select ''[]''::jsonb'" >/dev/null
if q -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi

echo "cases: $(q -tA -c "SELECT count(*) FROM check195.answers WHERE run='old'") answers, $(q -tA -c "SELECT count(*) FROM check195.answers WHERE run='old' AND answer LIKE 'ERR%'") refused requests"
echo "temporary files from six calls: old $((t1-t0)), new $((t3-t2))"
echo "STAGE195 isolated checks passed"
