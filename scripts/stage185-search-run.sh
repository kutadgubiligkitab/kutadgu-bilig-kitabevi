#!/usr/bin/env bash
# Stage 185's spelling rules on a throwaway PostgreSQL cluster: only the comparison functions, taken from the migration itself.
# Needs the PostgreSQL server binaries (PG_BIN, default: newest /usr/lib/postgresql).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
dir="$(mktemp -d /tmp/stage185.XXXXXX)"
port="${PG_PORT:-55485}"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
cleanup() { as_pg "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && chown postgres "$dir"
as_pg "$bin/initdb" -D "$dir/data" -U postgres -E UTF8 --locale=C.UTF-8 >/dev/null
as_pg "$bin/pg_ctl" -D "$dir/data" -o "-p $port -k $dir -c listen_addresses=''" -l "$dir/log" -w start >/dev/null
run() { psql -X -q -v ON_ERROR_STOP=1 -h "$dir" -p "$port" -U postgres -d postgres "$@"; }
run -c "CREATE SCHEMA private" >/dev/null
sed -n '/^CREATE OR REPLACE FUNCTION private.kutadgu_search_key(/,/^REVOKE ALL ON FUNCTION private.kutadgu_search_near/p' "$root/STAGE185_SEARCH_BANNER.sql" | run >/dev/null
run -At < "$root/scripts/stage185-search-assertions.sql" | tee "$dir/out"
if grep -q '^FAIL' "$dir/out"; then echo "FAILED"; exit 1; fi
# the website's copy of the rules (kutadgu-search-rank.js) must answer the same
node "$root/scripts/stage185-search-parity.js" psql -X -q -At -v ON_ERROR_STOP=1 -h "$dir" -p "$port" -U postgres -d postgres
echo "PASS all Stage 185 spelling cases"
