#!/usr/bin/env bash
# Applies STAGE162 to a throwaway PostgreSQL cluster and runs its assertions.
# Needs the PostgreSQL server binaries (PG_BIN, default: newest /usr/lib/postgresql).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
dir="$(mktemp -d /tmp/stage162.XXXXXX)"
port="${PG_PORT:-55434}"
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
run -f "$root/STAGE160_SET_SOLD_WHOLE.sql" >/dev/null
run -f "$root/scripts/stage162-isolated-fixture.sql" >/dev/null
# the three functions as they are before Stage 162
run -f "$root/STAGE162_ISBN_10_13_ROLLBACK.sql" >/dev/null 2>&1

hashes() {
  run -At -c "SELECT string_agg(proname || ' ' || md5(prosrc), E'\n' ORDER BY proname)
    FROM pg_proc WHERE proname IN ('query_public_book_catalog','admin_preview_book_volume_members','get_kutadgu_missing_searches')"
}
before="$(hashes)"
if [ "${PRINT_HASHES:-0}" = 1 ]; then echo "$before"; fi
run -f "$root/STAGE162_ISBN_10_13.sql" >/dev/null
# applying twice is safe
run -f "$root/STAGE162_ISBN_10_13.sql" >/dev/null
if [ "${PRINT_HASHES:-0}" = 1 ]; then echo "after:"; hashes; fi
run -f "$root/scripts/stage162-isolated-assertions.sql"

# the database and the website convert every number the same way
node -e '
const B = require(process.argv[1] + "/catalog-bibliography.js");
const rows = [];
let seed = 162;
const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
for (let i = 0; i < 3000; i++) {
  const core = String(next(1e9)).padStart(9, "0");
  for (const v of [core + "0123456789X"[next(11)], "978" + core + next(10), "979" + core + next(10), core]) rows.push(v);
}
const q = (s) => "\x27" + s + "\x27";
const both = rows.filter((v) => B.isbnForms(v).length === 2).length;
console.log("SELECT test.ok((SELECT count(*) FROM (VALUES " + rows.map((v) => "(" + q(v) + "," + q(B.isbnForms(v).join(",")) + ")").join(",") +
  ") AS t(v, want) WHERE array_to_string(private.kutadgu_isbn_forms(v), \x27,\x27) IS DISTINCT FROM want) = 0, " +
  q(rows.length + " numbers (" + both + " with two forms) convert as on the website") + ");");
' "$root" | run -At

# Rollback puts the earlier definitions back and keeps every row.
kept="$(run -At -c "SELECT count(*) FROM public.books")"
run -f "$root/STAGE162_ISBN_10_13_ROLLBACK.sql" >/dev/null
[ "$(hashes)" = "$before" ] || { echo "FAIL rollback definitions differ"; exit 1; }
[ "$(run -At -c "SELECT count(*) FROM pg_proc WHERE proname = 'kutadgu_isbn_forms'")" = 0 ]
[ "$(run -At -c "SELECT count(*) FROM public.books")" = "$kept" ]
echo "PASS rollback restores the earlier functions and keeps the data"
