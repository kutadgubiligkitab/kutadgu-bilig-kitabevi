#!/bin/bash
# Stages 198 and 199 (only the website server records reader views) on a throwaway local database: the rights change
# as intended, the server can record, both are safe to run twice, and the undos restore the rights.
# Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage198_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage198-isolated-fixture.sql" >/dev/null
fn="'public.reading_record_view(text,text)'"
got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = $fn::regprocedure")"
[[ "$got" == "d25c7603458774e2c65ac7cb09b8b017" ]] || { echo "the function differs from the live project ($got)" >&2; exit 1; }
rights() { q -tA -c "SELECT string_agg(r || '=' || has_function_privilege(r, $fn, 'execute'), ',') FROM unnest(ARRAY['anon','authenticated','service_role']) r"; }
is() { [[ "$2" == "$3" ]] || { echo "FAILED: $1: $2 (expected $3)" >&2; exit 1; }; }
record() { q -tA -c "SET ROLE $1" -c "SELECT public.reading_record_view('bk-1', repeat('$2', 64))" >/dev/null 2>&1 && echo ok || echo refused; }
total() { q -tA -c "SELECT coalesce(sum(total_readers), 0) FROM public.reading_view_stats"; }
before="anon=true,authenticated=true,service_role=false"
is "rights before" "$(rights)" "$before"
is "the public key records before the change" "$(record anon a)" ok
is "the server cannot record before the change" "$(record service_role b)" refused
q -f "$ROOT/STAGE199_READER_COUNT_CLOSE.sql" >/dev/null 2>&1 && { echo "FAILED: Stage 199 ran before Stage 198" >&2; exit 1; }
is "a refused Stage 199 changes nothing" "$(rights)" "$before"
q -f "$ROOT/STAGE198_READER_COUNT_SERVER.sql"; q -f "$ROOT/STAGE198_READER_COUNT_SERVER.sql"
is "rights after 198" "$(rights)" "anon=true,authenticated=true,service_role=true"
q -f "$ROOT/STAGE199_READER_COUNT_CLOSE.sql"; q -f "$ROOT/STAGE199_READER_COUNT_CLOSE.sql"
is "rights after 199" "$(rights)" "anon=false,authenticated=false,service_role=true"
is "the public key is refused" "$(record anon c)" refused
is "a signed-in reader is refused" "$(record authenticated d)" refused
is "the server records" "$(record service_role e)" ok
is "the count holds the two real views" "$(total)" 2
q -f "$ROOT/STAGE199_READER_COUNT_CLOSE_ROLLBACK.sql"
is "rights after the undo of 199" "$(rights)" "anon=true,authenticated=true,service_role=true"
q -f "$ROOT/STAGE198_READER_COUNT_SERVER_ROLLBACK.sql"
is "rights after the undo of 198" "$(rights)" "$before"
echo "stage198 and stage199 checks: PASS"
