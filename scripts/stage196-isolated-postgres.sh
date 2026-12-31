#!/bin/bash
# Stage 196 (no admin privilege before the two-step code) on a throwaway local database holding the functions as they read on
# the live project: the checks fail before it, pass after it, it is safe to run twice, and the undo restores what was there.
# Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage196_$$"
source "$ROOT/scripts/reader-notes-db-setup.sh"
run() { q -f "$1" >/dev/null 2>&1 || { q -f "$1"; exit 1; }; }
run "$ROOT/STAGE193_READER_NOTES.sql"
run "$ROOT/STAGE194_READER_NOTES_FIXES.sql"
run "$ROOT/scripts/stage196-isolated-fixture.sql"
# the cover data and search functions, taken from their own stages
sed -n '/^create table if not exists public.cover_image_meta/,/^grant execute on function public.save_cover_meta/p' "$ROOT/STAGE192_COVER_META.sql" | q >/dev/null
sed -n '/^CREATE OR REPLACE FUNCTION private.kutadgu_search_key/,/^REVOKE ALL ON FUNCTION private.kutadgu_search_near/p' "$ROOT/STAGE185_SEARCH_BANNER.sql" | q >/dev/null
sed -n '/^CREATE OR REPLACE FUNCTION public.search_reading_books/,/^\$function\$;/p' "$ROOT/STAGE185_SEARCH_BANNER.sql" | q >/dev/null
q -c "GRANT EXECUTE ON FUNCTION public.search_reading_books(text), public.reading_daily_quote(date) TO anon, authenticated" >/dev/null
# every function this stage changes must read here as it did on the live project when the stage was written
while read -r fn want; do
  got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = '$fn'::regprocedure")"
  [[ "$got" == "$want" ]] || { echo "$fn differs from the live project ($got)" >&2; exit 1; }
done <<'LIVE'
public.save_cover_meta(text,jsonb) 1229d6f19cbadf61b9526207ade6991a
private.reading_feature(text,uuid) 15efcaa99d66b16e6476c56781420a28
public.reading_note_save(uuid,text,text,integer,text,text,integer) 1c17c774962a7ae15a90fcc710b03bab
public.search_reading_books(text) 28158a31a99da7aa322df2d55f746766
public.reading_daily_quote(date) ba058d1f94150b10e8126869e6de32e9
private.reading_name_change_at(uuid) a4d073a70188610a97adb6d86defbeda
private.reading_name_limit() df121398a6b90204a70607ff7fe53778
LIVE
run "$ROOT/scripts/stage194-test-helpers.sql"
rules() { q -tA -c "SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || qual, E'\n' ORDER BY policyname) FROM pg_policies WHERE tablename LIKE 'book_review%'"; }
all() { shape; rules; }
same() { [[ "$2" == "$3" ]] || { echo "$1" >&2; diff <(echo "$2") <(echo "$3") >&2 || true; exit 1; }; }
checks() { q -tA -f "$ROOT/scripts/stage196-assertions.sql" 2>&1; }

before="$(all)"
{ checks || true; } | grep -q "FAILED: an admin without the code writes no cover data" || { echo "the checks do not see the gap before the stage" >&2; exit 1; }
run "$ROOT/STAGE196_ADMIN_AAL2.sql"
after="$(all)"
run "$ROOT/STAGE196_ADMIN_AAL2.sql"
same "a second run differs" "$after" "$(all)"
checks | grep -q "stage196 assertions: PASS" || { checks | grep -E "ERROR|FAILED|CONTEXT" >&2 || true; exit 1; }
run "$ROOT/STAGE196_ADMIN_AAL2_ROLLBACK.sql"
run "$ROOT/STAGE196_ADMIN_AAL2_ROLLBACK.sql"
same "the undo did not restore what was there" "$before" "$(all)"
run "$ROOT/STAGE196_ADMIN_AAL2.sql"
same "apply after the undo differs" "$after" "$(all)"
echo "STAGE196 isolated postgres: PASS"
