#!/bin/bash
# Stage 205 (the review findings on editing a reading book) on a throwaway local database: a linked book's cover cannot be
# written, a new cover needs the server's own upload record, one book cannot take another's stored picture, restore keeps
# newer cover settings, used pictures are kept, and the rollbacks of 205 and 202 work and refuse changed functions.
# Does not use production. Set PGHOST / PGPORT for another cluster.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage205_$$"
CONN=(${PGHOST:+-h "$PGHOST"} ${PGPORT:+-p "$PGPORT"})
pg() { sudo -u postgres psql "${CONN[@]}" "$@"; }
cleanup() { pg -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
pg -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { pg -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f - < "$ROOT/scripts/stage195-isolated-fixture.sql" >/dev/null
q -c 'DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '\''service_role'\'') THEN CREATE ROLE service_role; END IF; END $$' >/dev/null
# the same stand-ins and books as the Stage 202 check
sed -n "/^q >\/dev\/null <<'SQL'\$/,/^SQL\$/p" "$ROOT/scripts/stage202-isolated-postgres.sh" | sed '1d;$d' | q -f - >/dev/null
q >/dev/null <<'SQL'
GRANT USAGE ON SCHEMA public TO service_role;
ALTER TABLE public.books ADD COLUMN IF NOT EXISTS gallery_images jsonb;
CREATE TABLE IF NOT EXISTS public.store_hero_campaigns (image_url text);
CREATE TABLE IF NOT EXISTS public.store_hero_store_slides (image_url text);
ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS is_kids boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kids_recommended_at timestamptz;
-- the live children's switches function (Stage 176)
CREATE FUNCTION public.reading_admin_kids_set(p_edition_id uuid, p_kids boolean, p_recommended boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  IF p_kids IS NULL OR p_recommended IS NULL THEN RAISE EXCEPTION 'Choose both switches' USING errcode = '22023'; END IF;
  UPDATE public.reading_editions SET is_kids = p_kids,
    kids_recommended_at = CASE WHEN p_kids AND p_recommended THEN coalesce(kids_recommended_at, clock_timestamp()) END
  WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('kids', p_kids, 'recommended', p_kids AND p_recommended);
END
$$;
SQL
sed -n '/FUNCTION public.reading_admin_update_digital/,/^\$function\$;/p' "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" | q -f - >/dev/null
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS.sql" >/dev/null

shape() { q -tA -c "SELECT string_agg(p.oid::regprocedure::text || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-') || ':' || prosecdef, E'\n' ORDER BY p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private') AND p.proname NOT LIKE 't\_%'"; }
before="$(shape)"
q -f - < "$ROOT/STAGE205_READING_EDIT_HARDENING.sql" >/dev/null
q -f - < "$ROOT/STAGE205_READING_EDIT_HARDENING.sql" >/dev/null   # a second apply is harmless
if q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" >/dev/null 2>&1; then echo "FAIL: 202 rolled back under 205" >&2; exit 1; fi
q -f - < "$ROOT/scripts/stage205-isolated-cases.sql"
# a save and the clean-up at the same moment, in two sessions: exactly one of them gets the picture
RB='aaaaaaaa-0000-0000-0000-000000000003'
q >/dev/null <<SQL
INSERT INTO public.reading_editions (id, edition_key, kind, title, status, audience) VALUES ('$RB', 'dg-race', 'digital', 'Race', 'draft', 'preview');
SQL
race_key() { echo "book-covers/reading-edit/$RB/$1-1111-2222-3333-444444444444.jpg"; }
race_upload() { q -c "INSERT INTO private.reading_cover_uploads (key, edition_id, actor, created_at, stored_at) VALUES ('$(race_key "$1")', '$RB', '$RB', now() - interval '2 hours', now())" >/dev/null; }
[[ "$(q -tA -c "SET test.admin = 'yes'" -c "SELECT public.reading_admin_details('$RB')->>'stage205'")" == "true" ]] || { echo "FAIL: the edit window is not told Stage 205 is in" >&2; exit 1; }
SAVE() { echo "SELECT public.reading_admin_update_digital('$RB', 'Race', 'A', 'https://www.kutadgubilik.com/__r2/$(race_key "$1")')"; }
state() { q -tA -c "SELECT concat_ws('|', (cover_url IS NOT NULL)::text, (SELECT count(*) FROM private.reading_cover_uploads), (SELECT count(*) FROM private.reading_cover_uploads WHERE expired_at IS NOT NULL)) FROM public.reading_editions WHERE id = '$RB'"; }
# the clean-up first, not yet committed: the save waits for it and is refused
race_upload aaaaaaaa
q -c "BEGIN" -c "SELECT public.reading_cover_uploads_expired(60)" -c "SELECT pg_sleep(3)" -c "COMMIT" >/dev/null & first=$!
sleep 1
if said="$(q -c "SET test.admin = 'yes'" -c "$(SAVE aaaaaaaa)" 2>&1)"; then echo "FAIL: saved a picture the clean-up had taken" >&2; exit 1; fi
wait "$first"
[[ "$said" == *cover_not_stored* && "$(state)" == "false|1|1" ]] || { echo "FAIL: clean-up first: $(state) $said" >&2; exit 1; }
q -c "DELETE FROM private.reading_cover_uploads" >/dev/null
# the save first, not yet committed: the clean-up passes it by, and afterwards there is no record left for it to take
race_upload bbbbbbbb
q -c "SET test.admin = 'yes'" -c "BEGIN" -c "$(SAVE bbbbbbbb)" -c "SELECT pg_sleep(3)" -c "COMMIT" >/dev/null & first=$!
sleep 1
taken="$(q -tA -c "SELECT public.reading_cover_uploads_expired(60)")"
wait "$first"
[[ "$taken" == "[]" && "$(state)" == "true|0|0" && "$(q -tA -c "SELECT public.reading_cover_uploads_expired(60)")" == "[]" ]] || { echo "FAIL: save first: $taken $(state)" >&2; exit 1; }
q -c "DELETE FROM public.reading_events WHERE edition_id = '$RB'" -c "DELETE FROM public.reading_editions WHERE id = '$RB'" >/dev/null
UNDO="$ROOT/STAGE205_READING_EDIT_HARDENING_ROLLBACK.sql"
after="$(shape)"
guards() { q -tA -c "SELECT count(*) FROM pg_trigger WHERE tgname IN ('reading_editions_guard_cover','books_guard_reading_cover','store_hero_campaigns_guard_reading_cover','store_hero_store_slides_guard_reading_cover')"; }
[[ "$(guards)" == "4" ]] || { echo "FAIL: not all cover triggers" >&2; exit 1; }
# M2: the rollback needs the confirmation that no cover is waiting in storage, written into the file
confirmed() { sed "s/^SET LOCAL kutadgu.no_waiting_covers = 'no';/SET LOCAL kutadgu.no_waiting_covers = 'yes';/" "$UNDO" | q -f - 2>&1; }
refuses() {   # <why> <words the refusal must hold> <command...>
  local why="$1" words="$2" said; shift 2
  if said="$("$@" 2>&1)"; then echo "FAIL: $why: not refused" >&2; exit 1; fi
  [[ "$said" == *"$words"* ]] || { echo "FAIL: $why: refused for another reason: $said" >&2; exit 1; }
}
as_written() { q -f - < "$UNDO"; }
refuses "no confirmation" "confirm first" as_written
[[ "$(shape)" == "$after" && "$(guards)" == "4" ]] || { echo "FAIL: an unconfirmed rollback changed something" >&2; exit 1; }
q -c "INSERT INTO private.reading_cover_uploads (key, edition_id, actor, stored_at) VALUES ('book-covers/reading-edit/x/waiting.jpg', gen_random_uuid(), gen_random_uuid(), now())" >/dev/null
refuses "a picture still waiting" "upload records are left" confirmed
[[ "$(shape)" == "$after" && "$(guards)" == "4" && "$(q -tA -c "SELECT count(*) FROM private.reading_cover_uploads")" == "1" ]] || { echo "FAIL: a refused rollback changed something" >&2; exit 1; }
q -c "DELETE FROM private.reading_cover_uploads" >/dev/null
# and it stops whole when a function or a trigger it would remove has been changed
q -c "CREATE TABLE public.t_keep AS SELECT pg_get_functiondef('public.reading_cover_files_in_use(text[])'::regprocedure) AS def" >/dev/null
q -c "CREATE OR REPLACE FUNCTION public.reading_cover_files_in_use(p_keys text[]) RETURNS jsonb LANGUAGE sql STABLE AS 'select null::jsonb'" >/dev/null
refuses "a changed function" "changed since" confirmed
q -c "DO \$\$ DECLARE d text; BEGIN SELECT def INTO d FROM public.t_keep; EXECUTE d; END \$\$; DROP TABLE public.t_keep" >/dev/null
q -c "DROP TRIGGER books_guard_reading_cover ON public.books; CREATE TRIGGER books_guard_reading_cover BEFORE UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover()" >/dev/null
refuses "a changed trigger" "changed since" confirmed
[[ "$(guards)" == "4" ]] || { echo "FAIL: a refused 205 rollback removed a trigger" >&2; exit 1; }
q -f - < "$ROOT/STAGE205_READING_EDIT_HARDENING.sql" >/dev/null
[[ "$(shape)" == "$after" ]] || { echo "FAIL: shape after re-apply" >&2; exit 1; }
confirmed >/dev/null
[[ "$(shape)" == "$before" && "$(guards)" == "0" && "$(q -tA -c "SELECT to_regclass('private.reading_cover_uploads') IS NULL")" == "t" ]] || { echo "FAIL: the 205 rollback does not restore Stage 202" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
confirmed >/dev/null   # a second rollback is harmless
[[ "$(shape)" == "$before" ]] || { echo "FAIL: a second rollback changed something" >&2; exit 1; }
# L4: the 202 rollback refuses when any one of its functions has been changed
for fn in "private.reading_clean_line(p_text text) RETURNS text" "private.reading_details_source(p_edition_id uuid) RETURNS uuid"; do
  name="${fn%%(*}"
  q -c "CREATE TABLE public.t_keep AS SELECT pg_get_functiondef(oid) AS def FROM pg_proc WHERE oid = '${name}'::regproc" >/dev/null
  q -c "CREATE OR REPLACE FUNCTION ${fn} LANGUAGE sql AS 'select null::$(echo "${fn##* }")'" >/dev/null
  if q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" >/dev/null 2>&1; then echo "FAIL: 202 rollback dropped a changed $name" >&2; exit 1; fi
  q -c "DO \$\$ DECLARE d text; BEGIN SELECT def INTO d FROM public.t_keep; EXECUTE d; END \$\$; DROP TABLE public.t_keep" >/dev/null
done
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" >/dev/null
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" >/dev/null 2>&1 || { echo "FAIL: a second 202 rollback fails" >&2; exit 1; }
echo "STAGE205 isolated checks passed"
