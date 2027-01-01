#!/bin/bash
# Stage 197 (limits that deleting cannot reset, order and feedback limits, search_path) on a throwaway local database holding
# the functions as they read on the live project: the checks fail before it, pass after it, it is safe to run twice, and the
# undo restores what was there. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage197_$$"
source "$ROOT/scripts/reader-notes-db-setup.sh"
run() { q -f "$1" >/dev/null 2>&1 || { q -f "$1"; exit 1; }; }
run "$ROOT/scripts/stage197-isolated-fixture.sql"
run "$ROOT/scripts/stage197-isolated-live-functions.sql"
q -c "CREATE TRIGGER orders_reject_set_only_volume BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION private.kutadgu_orders_reject_set_only_volume();" >/dev/null
# every function this stage changes must read here as it did on the live project when the stage was written
while read -r fn want; do
  got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = '$fn'::regprocedure")"
  [[ "$got" == "$want" ]] || { echo "$fn differs from the live project ($got)" >&2; exit 1; }
done <<'LIVE'
public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text) 123590b822b5c5e26bd4e57238ff9e74
public.reading_reply_add(uuid,text,uuid,text) bfb71a46ee7161b8e4d80b12db11a623
public.reading_comment_add(text,text,uuid) b2c6109a1e0112e3a08d4e0f153dd0d5
public.catalog_identity_key(text) 653c09344711c3785f380bd5b07b25bc
public.catalog_credit_legacy_ambiguous(text) 127d924c6ef8a6b2c6eeed302c29183d
public.catalog_credit_legacy_join(text[]) d7fd5db443ea792d0ce7b360b0b76993
public.website_feedback_normalize(text) 4d47881b8db3ad7d59ad8573b4e34839
public.book_price_batch_new_cents(bigint,text,bigint,bigint) 68c569faf511beea210aeb38de05da7f
LIVE
# something written today and something older, to be seen by the copy the stage makes
run "$ROOT/scripts/stage197-isolated-before.sql"
same() { [[ "$2" == "$3" ]] || { echo "$1" >&2; diff <(echo "$2") <(echo "$3") >&2 || true; exit 1; }; }
config() { q -tA -c "SELECT string_agg(oid::regprocedure::text || ':' || coalesce(proconfig::text, '-'), E'\n' ORDER BY oid::regprocedure::text) FROM pg_proc WHERE pronamespace = 'public'::regnamespace"; }
all() { shape; config; }
answers() { q -tA -c "SELECT public.catalog_identity_key('  ئا  '), public.catalog_identity_key('null'), public.catalog_credit_legacy_ambiguous('ئا، ئە'),
  public.catalog_credit_legacy_join(ARRAY['ئە', '', 'ئا']), public.website_feedback_normalize(E'\t salam \n'), public.book_price_batch_new_cents(1000, 'up', 1000, 5), public.book_price_batch_new_cents(1000, 'down', 1000, 5)"; }
checks() { q -tA -f "$ROOT/scripts/stage197-isolated-assertions.sql" 2>&1; }

before="$(all)"; said="$(answers)"
{ checks || true; } | grep -q "FAILED: deleting a post does not give the pause back" || { echo "the checks do not see the gap before the stage" >&2; checks | tail -5 >&2; exit 1; }
run "$ROOT/STAGE197_MEMBER_LIMITS.sql"
after="$(all)"
same "the copy of the last day is wrong" "post:1" "$(q -tA -c "SELECT string_agg(kind || ':' || n, ',' ORDER BY kind) FROM (SELECT kind, count(*) n FROM private.reading_creations GROUP BY kind) x")"
run "$ROOT/STAGE197_MEMBER_LIMITS.sql"
same "a second run differs" "$after" "$(all)"
same "a second run copied again" "1" "$(q -tA -c "SELECT count(*) FROM private.reading_creations")"
same "the five functions answer differently" "$said" "$(answers)"
checks | grep -q "stage197 assertions: PASS" || { checks | grep -E "ERROR|FAILED|CONTEXT" >&2 || true; exit 1; }

# two orders from one reader at the same time: the second waits for the first and is refused
order() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q 2>&1 <<SQL
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000197009')::text, true) \g /dev/null
INSERT INTO public.orders (order_no, user_id) VALUES ('$1', '00000000-0000-4000-8000-000000197009');
SELECT pg_sleep($2) \g /dev/null
COMMIT;
SQL
}
q -c "INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-8000-000000197009')" >/dev/null
order KB-270101-9001 2 & first=$!
sleep 0.7
second="$(order KB-270101-9002 0 || true)"
wait "$first"
grep -q "order_too_fast" <<<"$second" || { echo "a second order at the same time got through: $second" >&2; exit 1; }

run "$ROOT/STAGE197_MEMBER_LIMITS_ROLLBACK.sql"
run "$ROOT/STAGE197_MEMBER_LIMITS_ROLLBACK.sql"
same "the undo did not restore what was there" "$before" "$(all)"
run "$ROOT/STAGE197_MEMBER_LIMITS.sql"
same "apply after the undo differs" "$after" "$(all)"
echo "STAGE197 isolated postgres: PASS"
