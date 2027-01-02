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
q -f - < "$ROOT/STAGE205_READING_EDIT_HARDENING_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before" ]] || { echo "FAIL: the 205 rollback does not restore Stage 202" >&2; diff <(echo "$before") <(shape) >&2; exit 1; }
left="$(q -tA -c "SELECT (to_regclass('private.reading_cover_uploads') IS NOT NULL)::int + (SELECT count(*) FROM pg_trigger WHERE tgname = 'reading_editions_guard_cover')")"
[[ "$left" == "0" ]] || { echo "FAIL: the 205 rollback leaves its table or trigger" >&2; exit 1; }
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
