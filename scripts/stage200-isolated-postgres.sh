#!/bin/bash
# Stage 200 (post pictures removed soon after their post goes; a hidden post's picture gets a new address) on a throwaway
# local database: it is safe to run twice, the checks pass, and the undo restores what was there. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage200_$$"
source "$ROOT/scripts/reader-notes-db-setup.sh"
run() { q -f "$1" >/dev/null 2>&1 || { q -f "$1"; exit 1; }; }
# the two functions this stage replaces must read here as they did on the live project when it was written
while read -r fn want; do
  got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = '$fn'::regprocedure")"
  [[ "$got" == "$want" ]] || { echo "$fn differs from the live project ($got)" >&2; exit 1; }
done <<'LIVE'
private.reading_post_orphan_files() bcb9b3ad9031b1c6f4c2b8f9c56a01e6
private.reading_push_tick() 8ef1bbb249d3c6efdfbccd571a37998c
LIVE
before="$(shape)"
run "$ROOT/STAGE200_POST_PICTURE_TIDY.sql"; full="$(shape)"
run "$ROOT/STAGE200_POST_PICTURE_TIDY.sql"
[[ "$(shape)" == "$full" ]] || { echo "running twice differs" >&2; exit 1; }
q -tA -f "$ROOT/scripts/stage200-isolated-assertions.sql" 2>&1 | grep -E "assertions: PASS" \
  || { q -tA -f "$ROOT/scripts/stage200-isolated-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
# a file moved but not yet recorded when the stage is undone: the post follows it
q -v ON_ERROR_STOP=1 >/dev/null <<SQL
BEGIN;
\ir $ROOT/scripts/stage200-isolated-helpers.sql
SELECT pg_temp.post(1, 'undo');
SELECT pg_temp.as_user(3); SELECT public.reading_admin_moderate('post', pg_temp.id('undo'), 'hide');
UPDATE storage.objects o SET name = c.new_path FROM private.reading_picture_changes c WHERE o.name = c.old_path;
COMMIT;
SQL
want="$(q -tA -c "SELECT new_path FROM private.reading_picture_changes WHERE new_path IS NOT NULL")"
[[ -n "$want" ]] || { echo "nothing was waiting for the undo" >&2; exit 1; }
run "$ROOT/STAGE200_POST_PICTURE_TIDY_ROLLBACK.sql"
[[ "$(q -tA -c "SELECT image_path FROM public.reading_posts WHERE body = 'undo'")" == "$want" ]] || { echo "the undo lost a moved picture" >&2; exit 1; }
[[ "$(shape)" == "$before" ]] || { echo "the undo does not restore what was there" >&2; diff <(echo "$before") <(shape) >&2 || true; exit 1; }
run "$ROOT/STAGE200_POST_PICTURE_TIDY_ROLLBACK.sql"
run "$ROOT/STAGE200_POST_PICTURE_TIDY.sql"
[[ "$(shape)" == "$full" ]] || { echo "applying again after the undo differs" >&2; exit 1; }
echo "stage200 checks: PASS"
