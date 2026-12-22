#!/usr/bin/env bash
# Applies STAGE158 to a throwaway PostgreSQL cluster and runs its assertions.
# Needs the PostgreSQL server binaries (PG_BIN, default: newest /usr/lib/postgresql).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
dir="$(mktemp -d /tmp/stage158.XXXXXX)"
port="${PG_PORT:-55432}"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
cleanup() { as_pg "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && chown postgres "$dir"
as_pg "$bin/initdb" -D "$dir/data" -U postgres -E UTF8 --locale=C.UTF-8 >/dev/null
as_pg "$bin/pg_ctl" -D "$dir/data" -o "-p $port -k $dir -c listen_addresses=''" -l "$dir/log" -w start >/dev/null
run() { psql -X -q -v ON_ERROR_STOP=1 -h "$dir" -p "$port" -U postgres -d postgres "$@"; }
run -f "$root/scripts/stage158-isolated-fixture.sql" >/dev/null
run -f "$root/STAGE158_ADMIN_BOOK_SET.sql" >/dev/null
run -f "$root/scripts/stage158-isolated-assertions.sql"

# A double tap: two sessions send the same request at the same time.
payload="$(run -At -c "SELECT test.payload(3, 'double')::text")"
call="SELECT set_config('request.jwt.claims', test.claims(), false); SET ROLE authenticated; BEGIN; SELECT public.admin_save_book_set('99999999-9999-4999-8999-999999999999', \$j\$${payload}\$j\$::jsonb)->>'replayed'; SELECT pg_sleep(1); COMMIT;"
before="$(run -At -c 'SELECT count(*) FROM public.books')"
run -At -c "$call" >"$dir/a" &
first=$!
sleep 0.3
run -At -c "$call" >"$dir/b"
wait "$first"
after="$(run -At -c 'SELECT count(*) FROM public.books')"
grep -qx false "$dir/a" && grep -qx true "$dir/b" && [ "$((after - before))" = 3 ] \
  || { echo "FAIL concurrent repeat created duplicates"; exit 1; }
echo "PASS concurrent repeat saves once"

# Rollback removes both functions and keeps every row.
run -f "$root/STAGE158_ADMIN_BOOK_SET_ROLLBACK.sql" >/dev/null
[ "$(run -At -c "SELECT count(*) FROM pg_proc WHERE proname IN ('admin_save_book_set','admin_list_book_sets')")" = 0 ]
[ "$(run -At -c 'SELECT count(*) FROM public.books')" = "$after" ]
echo "PASS rollback drops the functions and keeps the data"
