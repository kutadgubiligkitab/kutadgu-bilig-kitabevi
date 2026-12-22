#!/usr/bin/env bash
# Applies STAGE160 to a throwaway PostgreSQL cluster and runs its assertions.
# Needs the PostgreSQL server binaries (PG_BIN, default: newest /usr/lib/postgresql).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
dir="$(mktemp -d /tmp/stage160.XXXXXX)"
port="${PG_PORT:-55433}"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
cleanup() { as_pg "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && chown postgres "$dir"
as_pg "$bin/initdb" -D "$dir/data" -U postgres -E UTF8 --locale=C.UTF-8 >/dev/null
as_pg "$bin/pg_ctl" -D "$dir/data" -o "-p $port -k $dir -c listen_addresses=''" -l "$dir/log" -w start >/dev/null
run() { psql -X -q -v ON_ERROR_STOP=1 -h "$dir" -p "$port" -U postgres -d postgres "$@"; }
run -f "$root/scripts/stage158-isolated-fixture.sql" >/dev/null
run -f "$root/STAGE158_ADMIN_BOOK_SET.sql" >/dev/null
run -f "$root/scripts/stage160-isolated-fixture.sql" >/dev/null

# the replaced functions, as they are before Stage 160
hashes() {
  run -At -c "SELECT string_agg(n.nspname || '.' || p.proname || ' ' || md5(p.prosrc), E'\n' ORDER BY n.nspname, p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.proname IN ('admin_get_book_volume_group','admin_save_book_set','kutadgu_public_volume_group_json',
      'list_public_book_volume_catalog','query_public_book_catalog','quote_book_volume_cart')"
}
before="$(hashes)"
if [ "${PRINT_HASHES:-0}" = 1 ]; then echo "$before"; fi
run -f "$root/STAGE160_SET_SOLD_WHOLE.sql" >/dev/null
# applying twice is safe
run -f "$root/STAGE160_SET_SOLD_WHOLE.sql" >/dev/null
run -f "$root/scripts/stage160-isolated-assertions.sql"

# Rollback puts the earlier definitions back and keeps every row.
rows() { run -At -c "SELECT (SELECT count(*) FROM public.books) || '/' || (SELECT count(*) FROM public.orders) || '/' || (SELECT count(*) FROM public.member_cart_items)"; }
kept="$(rows)"
run -f "$root/STAGE160_SET_SOLD_WHOLE_ROLLBACK.sql" >/dev/null
[ "$(hashes)" = "$before" ] || { echo "FAIL rollback definitions differ"; exit 1; }
[ "$(run -At -c "SELECT count(*) FROM pg_trigger WHERE tgname IN ('orders_reject_set_only_volume','member_cart_items_skip_set_only_volume')")" = 0 ]
[ "$(run -At -c "SELECT count(*) FROM pg_proc WHERE proname IN ('list_public_set_only_volumes','kutadgu_set_only_group')")" = 0 ]
[ "$(rows)" = "$kept" ]
echo "PASS rollback restores the earlier functions and keeps the data"
