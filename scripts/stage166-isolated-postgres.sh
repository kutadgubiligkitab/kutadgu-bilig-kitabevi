#!/bin/bash
# Full reading chain up to STAGE166 on a throwaway local database: assertions, rollback, re-apply. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage166_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
for f in STAGE141_FREE_READING STAGE142_READING_AUDIENCE STAGE143_READING_CONFIRM_PUBLISH STAGE144_READING_SUBMIT_FLOW \
         STAGE145_READING_BOOKS_LIST STAGE146_READING_GENERATED_COVER STAGE147_READING_FIRST_PUBLISHED STAGE148_READING_ADMIN_PUBLISH_DELETE \
         STAGE149_READING_BATCH1 STAGE150_READING_PUBLISH_COVER_KEY STAGE154_READING_PAGE_SELECTION STAGE155_READING_PAGE_PROGRESS \
         STAGE156_READING_HIDDEN_UNTIL_PUBLISHED STAGE157_READING_UPLOAD_SAFETY STAGE159_READING_REVIEW_FIXES STAGE164_READING_PUBLISHED_REFS; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1
done
# comment lines are ignored: production holds two of the older functions without them
fingerprint() { q -tA -c "SELECT string_agg(proname || '(' || pg_get_function_identity_arguments(oid) || '):' || md5(regexp_replace(prosrc, E'\\n[ \\t]*--[^\\n]*', '', 'g')) || ':' || coalesce(proacl::text,'-'), ',' ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ~ '^_?reading'"; }
before="$(fingerprint)"
q -f "$ROOT/STAGE166_READING_QUEUE_PROGRESS_CANCEL.sql" >/dev/null
q -f "$ROOT/STAGE166_READING_QUEUE_PROGRESS_CANCEL.sql" >/dev/null 2>&1   # safe to run again
after="$(fingerprint)"
q -f "$ROOT/STAGE166_READING_QUEUE_PROGRESS_CANCEL_ROLLBACK.sql" >/dev/null
[[ "$(fingerprint)" == "$before" ]] || { echo "rollback did not restore the previous functions" >&2; diff <(tr ',' '\n' <<<"$before") <(tr ',' '\n' <<<"$(fingerprint)") >&2; exit 1; }
q -f "$ROOT/STAGE166_READING_QUEUE_PROGRESS_CANCEL.sql" >/dev/null
[[ "$(fingerprint)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; exit 1; }
# the Stage 156, 157 and 159 rules still hold with Stage 166 on top, then Stage 166 itself
cat "$ROOT/scripts/stage156-isolated-assertions.sql" "$ROOT/scripts/stage157-isolated-assertions.sql" "$ROOT/scripts/stage159-isolated-assertions.sql" "$ROOT/scripts/stage166-isolated-assertions.sql" \
  | q 2>&1 >/dev/null | grep -E "PASS|ERROR|FAIL"
echo "STAGE166 isolated postgres: PASS"
