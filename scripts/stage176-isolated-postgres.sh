#!/bin/bash
# STAGE176 on a throwaway local database, on top of STAGE168, 169, 172, 173, 174 and 175: assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage176_$$"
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
q -f "$ROOT/STAGE169_READING_SOCIAL.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE172_FORUM_UPGRADE.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE173_THREADS_AND_SHELF.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE174_READING_SETTINGS.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE175_REQUESTS_OFFLINE_REMINDER.sql" >/dev/null 2>&1
# everything the migration may touch: functions, tables, columns, constraints, indexes, triggers and storage rules
shape() { q -tA -c "SELECT string_agg(x, E'\n' ORDER BY x) FROM (
  SELECT 'f:' || n.nspname || '.' || proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || md5(prosrc) || ':' || coalesce(proacl::text,'-') AS x FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 't:' || n.nspname || '.' || relname || ':' || relkind::text || ':' || coalesce(relacl::text,'-') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','private','storage')
  UNION ALL SELECT 'c:' || table_schema || '.' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default,'-') FROM information_schema.columns WHERE table_schema IN ('public','private')
  UNION ALL SELECT 'k:' || conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace::regnamespace::text IN ('public','private')
  UNION ALL SELECT 'g:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'p:' || policyname || ':' || cmd FROM pg_policies) s"; }
# the shop columns the migration reads, as on the live project: the category page a book belongs to and updated_at
q -c "ALTER TABLE public.books ADD COLUMN source text, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT '2026-01-01';
  CREATE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.updated_at = now(); RETURN NEW; END';
  CREATE TRIGGER books_touch_updated_at BEFORE UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
  INSERT INTO public.books (title, author, price, image_url, stock, source) VALUES
    ('kids in stock', 'a', 10, '', 3, 'children.html'), ('kids sold out', 'a', 10, '', 0, 'children.html'), ('grown up', 'a', 10, '', 3, 'history.html');" >/dev/null
# a member's progress from before the migration, to prove it is left as it was
q -c "INSERT INTO auth.users(id) VALUES ('99999999-9999-4999-8999-999999999999');
  INSERT INTO public.reading_member_progress(user_id, edition_key, page_number, page_count, seen, finished_at, updated_at)
  VALUES ('99999999-9999-4999-8999-999999999999', 'dg-open', 3, 10, '{1,2,3}', NULL, '2026-01-01');" >/dev/null
rows() { q -tA -c "SELECT user_id, edition_key, page_number, page_count, seen, finished_at, updated_at FROM public.reading_member_progress ORDER BY 1, 2";
  q -tA -c "SELECT id, title, price, stock, stock_status, is_active, updated_at FROM public.books ORDER BY id"; }
# the function the rollback puts back, compared with the live project's before the migration is applied there
fingerprint() { q -tA -c "SELECT proname || ' ' || md5(replace(prosrc, E'\\r', '')) FROM pg_proc WHERE proname = 'reading_history_reset'"; }
fingerprint
before="$(shape)"; kept="$(rows)"
q -f "$ROOT/STAGE176_KIDS_READERS.sql" >/dev/null
[[ "$(q -tA -c "SELECT string_agg(title, ',' ORDER BY title) FROM public.books WHERE is_kids")" == "kids in stock,kids sold out" ]] || { echo "one-time start is wrong" >&2; exit 1; }
q -c "UPDATE public.books SET is_kids = false, updated_at = updated_at WHERE title = 'kids sold out'; ALTER TABLE public.books DISABLE TRIGGER books_touch_updated_at; UPDATE public.books SET updated_at = '2026-01-01'; ALTER TABLE public.books ENABLE TRIGGER books_touch_updated_at;" >/dev/null
q -f "$ROOT/STAGE176_KIDS_READERS.sql" >/dev/null 2>&1   # safe to run again
[[ "$(q -tA -c "SELECT string_agg(title, ',' ORDER BY title) FROM public.books WHERE is_kids")" == "kids in stock" ]] || { echo "running again turned a switch back on" >&2; exit 1; }
[[ "$(rows)" == "$kept" ]] || { echo "the migration changed existing rows" >&2; diff <(echo "$kept") <(rows) >&2; exit 1; }
after="$(shape)"
q -f "$ROOT/STAGE176_KIDS_READERS_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "rollback did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
fingerprint
q -f "$ROOT/STAGE176_KIDS_READERS.sql" >/dev/null
[[ "$(shape)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; diff <(echo "$after") <(shape) >&2; exit 1; }
q -tA -f "$ROOT/scripts/stage176-assertions.sql" 2>&1 | grep -E "STAGE176 assertions: PASS" || { q -tA -f "$ROOT/scripts/stage176-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
echo "new functions:"
q -tA -c "SELECT proname || ' ' || md5(replace(prosrc, E'\\r', '')) FROM pg_proc WHERE proname IN ('reading_history_reset','reading_kids_shelf','reading_kids_marks','reading_kids_mark_set','reading_admin_kids','reading_admin_kids_set') ORDER BY 1"
q -f "$ROOT/STAGE176_KIDS_READERS_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "rollback after use did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
echo "STAGE176 isolated postgres: PASS"
