#!/usr/bin/env bash
# Applies STAGE161 to a throwaway PostgreSQL cluster and runs its assertions.
# Needs the PostgreSQL server binaries (PG_BIN, default: newest /usr/lib/postgresql).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
dir="$(mktemp -d /tmp/stage161.XXXXXX)"
port="${PG_PORT:-55434}"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
cleanup() { as_pg "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && chown postgres "$dir"
as_pg "$bin/initdb" -D "$dir/data" -U postgres -E UTF8 --locale=C.UTF-8 >/dev/null
as_pg "$bin/pg_ctl" -D "$dir/data" -o "-p $port -k $dir -c listen_addresses=''" -l "$dir/log" -w start >/dev/null
run() { psql -X -q -v ON_ERROR_STOP=1 -h "$dir" -p "$port" -U postgres -d postgres "$@"; }
run -f "$root/scripts/stage161-isolated-fixture.sql" >/dev/null
# the staff table, its helper and its two admin functions, exactly as STAGE92 defines them
node -e '
const s=require("fs").readFileSync(process.argv[1],"utf8");
const cut=(a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);if(i<0||j<0)throw new Error("STAGE92 changed: "+a);return s.slice(i,j+b.length)};
console.log([
  cut("CREATE TABLE IF NOT EXISTS public.book_staff_users",");"),
  cut("CREATE OR REPLACE FUNCTION public.is_kutadgu_book_staff()","$$;"),
  cut("CREATE OR REPLACE FUNCTION public.add_kutadgu_book_staff","$addstaff$;"),
  cut("CREATE OR REPLACE FUNCTION public.set_kutadgu_book_staff_active","$setstaff$;"),
  "REVOKE ALL ON FUNCTION public.is_kutadgu_book_staff(), public.add_kutadgu_book_staff(text), public.set_kutadgu_book_staff_active(uuid, boolean) FROM PUBLIC, anon;",
  "GRANT EXECUTE ON FUNCTION public.is_kutadgu_book_staff(), public.add_kutadgu_book_staff(text), public.set_kutadgu_book_staff_active(uuid, boolean) TO authenticated;"
].join("\n\n"));
' "$root/STAGE92_BOOK_STAFF_SECURITY.sql" > "$dir/stage92-part.sql"
chmod 644 "$dir/stage92-part.sql"
run -f "$dir/stage92-part.sql" >/dev/null

hashes() {
  run -At -c "SELECT string_agg(proname || ' ' || md5(prosrc) || ' ' || coalesce(proacl::text, ''), E'\n' ORDER BY proname)
    FROM pg_proc WHERE proname IN ('is_kutadgu_book_staff','add_kutadgu_book_staff','set_kutadgu_book_staff_active')"
}
before="$(hashes)"
if [ "${PRINT_HASHES:-0}" = 1 ]; then echo "$before"; fi
run -f "$root/STAGE161_BOOK_STAFF_DELETE.sql" >/dev/null
# applying twice is safe
run -f "$root/STAGE161_BOOK_STAFF_DELETE.sql" >/dev/null
run -f "$root/scripts/stage161-isolated-assertions.sql"
if [ "${PRINT_HASHES:-0}" = 1 ]; then run -At -c "SELECT proname || ' ' || md5(prosrc) FROM pg_proc WHERE proname LIKE '%kutadgu_book_staff%' ORDER BY 1"; fi

run -f "$root/STAGE161_BOOK_STAFF_DELETE_ROLLBACK.sql" >/dev/null
[ "$(hashes)" = "$before" ] || { echo "FAIL rollback definitions differ"; exit 1; }
[ "$(run -At -c "SELECT count(*) FROM pg_proc WHERE proname = 'delete_kutadgu_book_staff'")" = 0 ]
[ "$(run -At -c "SELECT count(*) || '/' || count(*) FILTER (WHERE NOT active) FROM public.book_staff_users")" = 1/1 ]
echo "PASS rollback restores the earlier functions and keeps the rows"
