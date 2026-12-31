#!/bin/bash
# Stage 193 (readers' notes) on a throwaway local database, on top of Stages 168 to 183 and the live wording:
# the migration is applied twice, rolled back to exactly the shape before it, applied again and then tried.
# Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage193_$$"
source "$ROOT/scripts/reader-notes-db-setup.sh"
before="$(shape)"
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1 || { q -f "$ROOT/STAGE193_READER_NOTES.sql"; exit 1; }
full="$(shape)"
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1   # safe to run again
[[ "$(shape)" == "$full" ]] || { echo "second run differs" >&2; diff <(echo "$full") <(shape) >&2; exit 1; }
rollback() { q -f "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql" >/dev/null 2>&1 || { q -f "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql"; exit 1; }; }
rollback; rollback   # safe to run again
[[ "$(shape)" == "$before" ]] || { echo "rollback did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1
[[ "$(shape)" == "$full" ]] || { echo "re-apply differs" >&2; diff <(echo "$full") <(shape) >&2; exit 1; }
q -tA -f "$ROOT/scripts/stage193-assertions.sql" 2>&1 | grep -E "assertions: PASS" || { q -tA -f "$ROOT/scripts/stage193-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }
# rolled back again after use
rollback
[[ "$(shape)" == "$before" ]] || { echo "rollback after use did not restore the previous shape" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
echo "STAGE193 isolated postgres: PASS"
