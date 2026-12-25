#!/bin/bash
# Stage 178 («سۆھبەت») on a throwaway local database, on top of Stages 168 to 176: each migration is applied twice,
# rolled back to exactly the shape before it, applied again and then tried. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage178_$$"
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
# as on the live project before Stage 176
q -c "ALTER TABLE public.books ADD COLUMN source text, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT '2026-01-01';
  CREATE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.updated_at = now(); RETURN NEW; END';
  CREATE TRIGGER books_touch_updated_at BEFORE UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();" >/dev/null
q -f "$ROOT/STAGE170_READING_LINK_SHOP_BOOK.sql" >/dev/null 2>&1; q -f "$ROOT/STAGE171_READING_DELETE_ANY.sql" >/dev/null 2>&1
q -f "$ROOT/STAGE176_KIDS_READERS.sql" >/dev/null 2>&1

stages=()
for f in STAGE178A_SAFETY STAGE178B_WRITING STAGE178C_COMMUNITY STAGE179_FIXES; do [[ -f "$ROOT/$f.sql" ]] && stages+=("$f"); done
shapes=()
for f in "${stages[@]}"; do
  shapes+=("$(shape)")
  q -f "$ROOT/$f.sql" >/dev/null 2>&1 || { q -f "$ROOT/$f.sql"; exit 1; }
  q -f "$ROOT/$f.sql" >/dev/null 2>&1   # safe to run again
done
full="$(shape)"
for (( i=${#stages[@]}-1; i>=0; i-- )); do
  q -f "$ROOT/${stages[$i]}_ROLLBACK.sql" >/dev/null
  [[ "$(shape)" == "${shapes[$i]}" ]] || { echo "${stages[$i]}: rollback did not restore the previous shape" >&2; diff <(echo "${shapes[$i]}") <(shape) >&2; exit 1; }
done
for f in "${stages[@]}"; do q -f "$ROOT/$f.sql" >/dev/null 2>&1; done
[[ "$(shape)" == "$full" ]] || { echo "re-apply differs" >&2; diff <(echo "$full") <(shape) >&2; exit 1; }
for f in "${stages[@]}"; do
  a="$ROOT/scripts/$(echo "$f" | sed -E 's/^STAGE([0-9A-Z]+)_.*/stage\L\1/')-assertions.sql"
  q -tA -f "$a" 2>&1 | grep -E "assertions: PASS" || { q -tA -f "$a" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
done
# rolled back again after use
for (( i=${#stages[@]}-1; i>=0; i-- )); do q -f "$ROOT/${stages[$i]}_ROLLBACK.sql" >/dev/null; done
[[ "$(shape)" == "${shapes[0]}" ]] || { echo "rollback after use did not restore the previous shape" >&2; diff <(echo "${shapes[0]}") <(shape) >&2; exit 1; }
echo "STAGE178 isolated postgres: PASS"
