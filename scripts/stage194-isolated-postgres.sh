#!/bin/bash
# Stage 194 (fixes to readers' notes) on a throwaway local database, on top of Stages 141 to 193 and the live wording:
# applied twice, undone and applied again, then tried: behaviour, two writers at once, the real sender against the
# database, and both undo scripts run over saved data. Does not use production.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage194_$$"
source "$ROOT/scripts/reader-notes-db-setup.sh"
run() { q -f "$1" >/dev/null 2>&1 || { q -f "$1"; exit 1; }; }
apply193() { run "$ROOT/STAGE193_READER_NOTES.sql"; }
apply() { run "$ROOT/STAGE194_READER_NOTES_FIXES.sql"; }
undo() { run "$ROOT/STAGE194_READER_NOTES_FIXES_ROLLBACK.sql"; }
undo193() { run "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql"; }
same() { [[ "$2" == "$3" ]] || { echo "$1" >&2; diff <(echo "$2") <(echo "$3") >&2 || true; exit 1; }; }

original="$(shape)"
apply193
# every phrase this stage replaces must read as it did on the live project when the stage was written
while read -r fn want; do
  got="$(q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = '$fn'::regprocedure")"
  [[ "$got" == "$want" ]] || { echo "$fn differs from the live project" >&2; exit 1; }
done <<'LIVE'
public.reading_sender_claim() 57a4bfb2da10a78373e082a4996779eb
public.reading_report(text,uuid,text,text) 382c865795e0b09ec3a6fe5cd3664391
private.reading_report_add(uuid,text,uuid,uuid,text,text,text) a3740eaaacc6f76fb658c2e560f38c22
public.reading_bell_list(text,boolean,timestamptz,integer) a78fbb482bd82a7919cc7d33a4178b2b
public.reading_notices_list(timestamptz,integer) 9bc88b5427c5b308d7f502c295a29abc
public.reading_admin_ban(text,uuid,integer) 35c346c7a2ecd8fa1c8e830fef642500
public.reading_admin_resolve_report(uuid,text) 28002467c0035750b7035b48ddedee84
LIVE
at193="$(shape)"
apply
full="$(shape)"
apply   # safe to run again
same "second run differs" "$full" "$(shape)"
# Stage 193 must not be run over the fixes, nor undone before them
! q -f "$ROOT/STAGE193_READER_NOTES.sql" >/dev/null 2>&1 || { echo "Stage 193 ran over Stage 194" >&2; exit 1; }
! q -f "$ROOT/STAGE193_READER_NOTES_ROLLBACK.sql" >/dev/null 2>&1 || { echo "Stage 193 was undone under Stage 194" >&2; exit 1; }
same "a refused script changed something" "$full" "$(shape)"
undo; undo   # safe to run again
# what the undo keeps: the report copy removal, where bans came from, and the reading of one report copy
kept='reading_report_forget_note|reading_reports_forget_note|reading_ban_keep_previous|reading_comment_bans|reading_admin_report_text|reading_admin_ban\(|reading_admin_resolve_report'
same "undo did not restore Stage 193" "$(echo "$at193" | grep -Ev "$kept")" "$(shape | grep -Ev "$kept")"
apply
same "re-apply differs" "$full" "$(shape)"
undo; undo193; undo193
same "both undos did not restore the shape before Stage 193" "$original" "$(shape)"
apply193; apply
same "apply after both undos differs" "$full" "$(shape)"

q -tA -f "$ROOT/scripts/stage194-assertions.sql" 2>&1 | grep -E "assertions: PASS" || { q -tA -f "$ROOT/scripts/stage194-assertions.sql" 2>&1 | grep -E "ERROR|FAILED|DETAIL|CONTEXT|LINE" >&2; exit 1; }

# ---- saved data from here on ----
run "$ROOT/scripts/stage194-test-helpers.sql"
q >/dev/null <<'SQL'
SELECT t.readers(1, 3);
INSERT INTO public.admin_users(user_id) VALUES (t.uid(1));
SET session_replication_role = replica;
INSERT INTO public.reading_versions (edition_id, seq, version, status, source_key)
  SELECT id, 1, 'v1', 'prepared', 'reading-source/t-open' FROM public.reading_editions WHERE edition_key = 'dg-open';
UPDATE public.reading_editions e SET published_version_id = v.id FROM public.reading_versions v WHERE v.edition_id = e.id AND e.edition_key = 'dg-open';
INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
  SELECT v.id, 'p' || lpad(n::text, 4, '0'), n, n, 'reading-pages/t/' || n, 100, 100, '0123456789abcdef'
  FROM public.reading_versions v, generate_series(1, 40) n WHERE v.source_key = 'reading-source/t-open';
SET session_replication_role = origin;
UPDATE public.reading_forum_features SET mode = 'all' WHERE feature = 'notes';
INSERT INTO public.reading_note_creations (user_id) SELECT t.uid(2) FROM generate_series(1, 199);
SQL

# two saves at the same moment for the last place of the day: the second waits for the first, then is refused
save() { echo "SELECT t.as_user(2); SELECT public.reading_note_save(NULL, 'dg-open', '$1', NULL, 'at once', 'me')"; }
q >/dev/null -c "BEGIN" -c "$(save p0001)" -c "SELECT pg_sleep(2)" -c "COMMIT" &
first=$!
sleep 0.8
second="$(q -tA -c "$(save p0002)" 2>&1 || true)"
wait "$first"
[[ "$second" == *"Daily note limit"* ]] || { echo "the 201st save was not refused: $second" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) || ':' || (SELECT count(*) FROM public.reading_notes WHERE user_id = t.uid(2)) FROM public.reading_note_creations WHERE user_id = t.uid(2)")" == "200:1" ]] \
  || { echo "two saves at once did not end with 200 creations and one note" >&2; exit 1; }
# a delete and a new save at the same moment give nothing back either
q >/dev/null -c "BEGIN" -c "SELECT t.as_user(2); SELECT public.reading_note_delete((SELECT id FROM public.reading_notes WHERE user_id = t.uid(2)))" -c "SELECT pg_sleep(1.5)" -c "COMMIT" &
first=$!
sleep 0.5
second="$(q -tA -c "$(save p0003)" 2>&1 || true)"
wait "$first"
[[ "$second" == *"Daily note limit"* ]] || { echo "a delete gave a place back: $second" >&2; exit 1; }

# two changes made from the same copy at the same moment: only one is kept
id="$(q -tA -c "SELECT t.as_user(3); SELECT public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'as read', 'me')->>'id'" | tail -1)"
change() { echo "SELECT t.as_user(3); SELECT public.reading_note_save('$id', NULL, NULL, NULL, '$1', 'me', 1)"; }
q >/dev/null -c "BEGIN" -c "$(change 'from one phone')" -c "SELECT pg_sleep(2)" -c "COMMIT" &
first=$!
sleep 0.8
second="$(q -tA -c "$(change 'from another')" 2>&1 || true)"
wait "$first"
[[ "$second" == *'"stale"'* ]] || { echo "the second change from the same copy was not refused: $second" >&2; exit 1; }
[[ "$(q -tA -c "SELECT body || ':' || revision FROM public.reading_notes WHERE id = '$id'")" == "from one phone:2" ]] \
  || { echo "the first change was not the one kept" >&2; exit 1; }
echo "two writers at once: PASS"

STAGE194_DB="$DB" node "$ROOT/scripts/stage194-push-tests.mjs"

# ---- both undo scripts over saved notes, reports, notifications and bans ----
q >/dev/null <<'SQL'
DELETE FROM public.push_outbox; DELETE FROM public.reading_notices; DELETE FROM public.reading_notes; DELETE FROM public.reading_note_fanout;
DELETE FROM public.reading_follows; DELETE FROM public.reading_blocks; DELETE FROM public.push_settings;
SQL
q -tA -f "$ROOT/scripts/stage194-undo-data.sql" >/dev/null 2>&1 || { q -f "$ROOT/scripts/stage194-undo-data.sql"; exit 1; }
undo
# the older rule shows the second edition's note to another reader, and never the removed edition's
seen="$(q -tA -c "SELECT string_agg(body, ',' ORDER BY body) FROM public.reading_notes n WHERE private.reading_note_visible(t.uid(83), n.user_id, n.visibility, n.status, n.edition_key) AND n.user_id = t.uid(80)" )"
[[ "$seen" == "still waiting for its followers" ]] || { echo "after the Stage 194 undo another reader sees: $seen" >&2; exit 1; }
[[ "$(q -tA -c "SELECT count(*) FROM public.reading_notes WHERE body = 'from the first edition' AND edition_key LIKE 'gone-%'")" == "1" ]] || { echo "the old note was not set aside" >&2; exit 1; }
undo193
q -tA -f "$ROOT/scripts/stage194-undo-check.sql" 2>&1 | grep -E "PASS" || { q -f "$ROOT/scripts/stage194-undo-check.sql"; exit 1; }
echo "STAGE194 isolated postgres: PASS"
