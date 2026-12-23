#!/bin/bash
# STAGE168 on a throwaway local database: assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage168_$$"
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
shape() { q -tA -c "SELECT string_agg(x, ',' ORDER BY x) FROM (
  SELECT 'f:' || n.nspname || '.' || proname || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') AS x FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 't:' || n.nspname || '.' || relname || ':' || relkind::text || ':' || coalesce(relacl::text,'-') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','private')
  UNION ALL SELECT 'g:' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal) s"; }
before="$(shape)"
q -f "$ROOT/STAGE168_READING_COMMUNITY.sql" >/dev/null
q -f "$ROOT/STAGE168_READING_COMMUNITY.sql" >/dev/null 2>&1   # safe to run again
after="$(shape)"
q -f "$ROOT/STAGE168_READING_COMMUNITY_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "rollback did not restore the previous shape" >&2; diff <(tr ',' '\n' <<<"$before") <(tr ',' '\n' <<<"$(shape)") >&2; exit 1; }
q -f "$ROOT/STAGE168_READING_COMMUNITY.sql" >/dev/null
[[ "$(shape)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; exit 1; }
q -f "$ROOT/scripts/stage168-isolated-assertions.sql" 2>&1 >/dev/null | grep -E "PASS|ERROR|FAIL|DETAIL|CONTEXT|LINE"
echo "STAGE168 isolated postgres: PASS"
