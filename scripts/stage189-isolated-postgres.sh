#!/bin/bash
# Stage 188 on a throwaway local database, on top of the reading chain: applied twice, rolled back to exactly the functions
# before it, applied again, then the reading assertions that finish a book and its own. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage189_$$"
cleanup() { sudo -u postgres psql -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\";" >/dev/null
q() { sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$ROOT/scripts/stage127-isolated-fixture.sql" >/dev/null
for f in STAGE141_FREE_READING STAGE142_READING_AUDIENCE STAGE143_READING_CONFIRM_PUBLISH STAGE144_READING_SUBMIT_FLOW \
         STAGE145_READING_BOOKS_LIST STAGE146_READING_GENERATED_COVER STAGE147_READING_FIRST_PUBLISHED STAGE148_READING_ADMIN_PUBLISH_DELETE \
         STAGE149_READING_BATCH1 STAGE150_READING_PUBLISH_COVER_KEY STAGE154_READING_PAGE_SELECTION STAGE155_READING_PAGE_PROGRESS \
         STAGE156_READING_HIDDEN_UNTIL_PUBLISHED STAGE157_READING_UPLOAD_SAFETY STAGE159_READING_REVIEW_FIXES STAGE164_READING_PUBLISHED_REFS \
         STAGE166_READING_QUEUE_PROGRESS_CANCEL STAGE167_READING_SPLIT_PAGES STAGE188_READING_COMPLETE_STEADY; do
  q -f "$ROOT/$f.sql" >/dev/null 2>&1
done
fingerprint() { q -tA -c "SELECT string_agg(proname || ':' || md5(regexp_replace(prosrc, E'\\n[ \\t]*--[^\\n]*', '', 'g')) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-'), ',' ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ~ '^_?reading'"; }
before="$(fingerprint)"
q -f "$ROOT/STAGE189_READING_COVER_ONLY.sql" >/dev/null
q -f "$ROOT/STAGE189_READING_COVER_ONLY.sql" >/dev/null 2>&1   # safe to run again
after="$(fingerprint)"
q -f "$ROOT/STAGE189_READING_COVER_ONLY_ROLLBACK.sql" >/dev/null
[[ "$(fingerprint)" == "$before" ]] || { echo "rollback did not restore the previous functions" >&2; diff <(tr ',' '\n' <<<"$before") <(tr ',' '\n' <<<"$(fingerprint)") >&2; exit 1; }
q -f "$ROOT/STAGE189_READING_COVER_ONLY.sql" >/dev/null
[[ "$(fingerprint)" == "$after" && "$after" != "$before" ]] || { echo "re-apply differs" >&2; exit 1; }
# (the Stage 159 privilege check names the upload function by its old argument list, which Stages 167 and 189 extend)
cat "$ROOT/scripts/stage156-isolated-assertions.sql" "$ROOT/scripts/stage157-isolated-assertions.sql" \
  <(sed 's/reading_admin_bind_upload(uuid,text,integer\[\],integer,boolean)/reading_admin_bind_upload(uuid,text,integer[],integer,boolean,boolean,boolean)/' "$ROOT/scripts/stage159-isolated-assertions.sql") \
  "$ROOT/scripts/stage166-isolated-assertions.sql" <(sed 's/integer, boolean, boolean)/integer, boolean, boolean, boolean)/g' "$ROOT/scripts/stage167-isolated-assertions.sql") "$ROOT/scripts/stage188-isolated-assertions.sql" "$ROOT/scripts/stage189-isolated-assertions.sql" \
  | q 2>&1 >/dev/null | grep -E "PASS|ERROR|FAIL"
echo "STAGE189 isolated postgres: PASS"
