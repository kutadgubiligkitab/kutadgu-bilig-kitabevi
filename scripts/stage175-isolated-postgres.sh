#!/bin/bash
# STAGE175 on a throwaway local database, on top of STAGE168, 169, 172, 173 and 174: assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage175_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
for f in STAGE141_FREE_READING STAGE142_READING_AUDIENCE STAGE143_READING_CONFIRM_PUBLISH STAGE144_READING_SUBMIT_FLOW \
         STAGE145_READING_BOOKS_LIST STAGE146_READING_GENERATED_COVER STAGE147_READING_FIRST_PUBLISHED STAGE148_READING_ADMIN_PUBLISH_DELETE \
         STAGE149_READING_BATCH1 STAGE150_READING_PUBLISH_COVER_KEY STAGE154_READING_PAGE_SELECTION STAGE155_READING_PAGE_PROGRESS \
         STAGE156_READING_HIDDEN_UNTIL_PUBLISHED STAGE157_READING_UPLOAD_SAFETY STAGE159_READING_REVIEW_FIXES STAGE164_READING_PUBLISHED_REFS STAGE166_READING_QUEUE_PROGRESS_CANCEL STAGE167_READING_SPLIT_PAGES; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1
done
q -f "$ROOT/scripts/stage168-isolated-fixture.sql" >/dev/null
q -f "$ROOT/STAGE168_READING_COMMUNITY.sql" >/dev/null 2>&1
q -f "$ROOT/scripts/stage169-isolated-fixture.sql" >/dev/null
# everything the migration may touch: functions, tables, columns, constraints, indexes, triggers and storage rules
q -f "$ROOT/STAGE169_READING_SOCIAL.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE172_FORUM_UPGRADE.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE173_THREADS_AND_SHELF.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE174_READING_SETTINGS.sql" >/dev/null 2>&1
# everything the migration may touch: functions, tables, columns, constraints, indexes, triggers and storage rules
shape() { q -tA -c "SELECT string_agg(x, E'\n' ORDER BY x) FROM (
  SELECT 'f:' || n.nspname || '.' || proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || md5(prosrc) || ':' || coalesce(proacl::text,'-') AS x FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 't:' || n.nspname || '.' || relname || ':' || relkind::text || ':' || coalesce(relacl::text,'-') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','private','storage')
  UNION ALL SELECT 'c:' || table_schema || '.' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default,'-') FROM information_schema.columns WHERE table_schema IN ('public','private')
  UNION ALL SELECT 'k:' || conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace::regnamespace::text IN ('public','private')
  UNION ALL SELECT 'g:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'p:' || policyname || ':' || cmd FROM pg_policies) s"; }
# a member's progress and a notification from before the migration, to prove they are left as they were
q -c "INSERT INTO auth.users(id) VALUES ('99999999-9999-4999-8999-999999999999');
  INSERT INTO public.reading_member_progress(user_id, edition_key, page_number, page_count, seen, finished_at, updated_at)
  VALUES ('99999999-9999-4999-8999-999999999999', 'dg-open', 3, 10, '{1,2,3}', NULL, '2026-01-01');
  INSERT INTO public.reading_notices(user_id, kind, title, body, dedupe_key) VALUES ('99999999-9999-4999-8999-999999999999', 'reply', 't', 'b', 'old-1');" >/dev/null
rows() { q -tA -c "SELECT user_id, edition_key, page_number, page_count, seen, finished_at, updated_at FROM public.reading_member_progress ORDER BY 1, 2";
  q -tA -c "SELECT user_id, kind, title, body, dedupe_key, read_at FROM public.reading_notices ORDER BY dedupe_key"; }
# the functions the rollback puts back, compared with the live project's before it is applied there
fingerprint() { q -tA -c "SELECT proname || ' ' || md5(replace(prosrc, E'\\r', '')) FROM pg_proc WHERE proname IN ('reading_bell_list','reading_sender_claim','reading_book_state') ORDER BY 1"; }
fingerprint
before="$(shape)"; kept="$(rows)"
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER.sql" >/dev/null
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER.sql" >/dev/null 2>&1   # safe to run again
[[ "$(rows)" == "$kept" ]] || { echo "the migration changed existing rows" >&2; exit 1; }
after="$(shape)"
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "rollback did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER.sql" >/dev/null
[[ "$(shape)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; diff <(echo "$after") <(shape) >&2; exit 1; }
q -tA -f "$ROOT/scripts/stage175-assertions.sql" 2>&1 | grep -E "STAGE175 assertions: PASS" || { q -tA -f "$ROOT/scripts/stage175-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
fingerprint
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "rollback after use did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
echo "STAGE175 isolated postgres: PASS"
