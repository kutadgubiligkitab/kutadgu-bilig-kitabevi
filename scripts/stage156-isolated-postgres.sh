#!/bin/bash
# Full reading chain + STAGE156 on a throwaway local database: assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage156_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
for f in STAGE141_FREE_READING STAGE142_READING_AUDIENCE STAGE143_READING_CONFIRM_PUBLISH STAGE144_READING_SUBMIT_FLOW \
         STAGE145_READING_BOOKS_LIST STAGE146_READING_GENERATED_COVER STAGE147_READING_FIRST_PUBLISHED STAGE148_READING_ADMIN_PUBLISH_DELETE \
         STAGE149_READING_BATCH1 STAGE150_READING_PUBLISH_COVER_KEY STAGE154_READING_PAGE_SELECTION STAGE155_READING_PAGE_PROGRESS; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1
done
fingerprint() { q -tA -c "SELECT string_agg(proname || ':' || md5(prosrc), ',' ORDER BY proname) FROM pg_proc WHERE proname IN ('_reading_publish_core','reading_runner_complete','reading_admin_submit','reading_admin_show','reading_publish_begin','_reading_progress_json')"; }
before="$(fingerprint)"
q -f "$ROOT/STAGE156_READING_HIDDEN_UNTIL_PUBLISHED.sql" >/dev/null
q -f "$ROOT/STAGE156_READING_HIDDEN_UNTIL_PUBLISHED.sql" >/dev/null   # safe to run again
after="$(fingerprint)"
q -f "$ROOT/STAGE156_READING_HIDDEN_UNTIL_PUBLISHED_ROLLBACK.sql" >/dev/null
[[ "$(fingerprint)" == "$before" ]] || { echo "rollback did not restore the previous functions" >&2; exit 1; }
q -f "$ROOT/STAGE156_READING_HIDDEN_UNTIL_PUBLISHED.sql" >/dev/null
[[ "$(fingerprint)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; exit 1; }
# assertions; ON_ERROR_STOP makes any failed check fail the script
q -f "$ROOT/scripts/stage156-isolated-assertions.sql" 2>&1 | grep -E "PASS|ERROR|FAIL"
echo "STAGE156 isolated postgres: PASS"
