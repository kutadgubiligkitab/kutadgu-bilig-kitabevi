#!/bin/bash
# Stage 201 (the reading list says useOwnCover) on a throwaway local database: every answer is the same as before except
# the one new field, a second apply is harmless, the rollback restores the old functions and a changed function is never
# overwritten. Does not use production. Set PGHOST / PGPORT for a cluster that is not on the default port.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage201_$$"
CONN=(${PGHOST:+-h "$PGHOST"} ${PGPORT:+-p "$PGPORT"})
pg() { sudo -u postgres psql "${CONN[@]}" "$@"; }
cleanup() { pg -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
pg -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { pg -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f - < "$ROOT/scripts/stage195-isolated-fixture.sql" >/dev/null
q -f - < "$ROOT/STAGE195_DB_IO.sql" >/dev/null
# the single-book read as it is live (the rollback file holds it), and the page columns it reads
q -c "ALTER TABLE public.reading_pages ADD COLUMN IF NOT EXISTS number integer, ADD COLUMN IF NOT EXISTS blank boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS fit_width integer, ADD COLUMN IF NOT EXISTS fit_height integer, ADD COLUMN IF NOT EXISTS zoom_key text,
  ADD COLUMN IF NOT EXISTS zoom_width integer, ADD COLUMN IF NOT EXISTS zoom_height integer" >/dev/null
sed -n '/FUNCTION public.reading_public_edition(p_edition_key/,/^\$function\$;/p' "$ROOT/STAGE201_READING_COVER_SOURCES_ROLLBACK.sql" | q -f - >/dev/null
# one book of each kind is set to use its own cover
q -c "UPDATE public.reading_versions SET prep_params = prep_params || '{\"useOwnCover\": true}' WHERE id IN (SELECT published_version_id FROM public.reading_editions WHERE published_version_id IS NOT NULL ORDER BY edition_key LIMIT 5)" >/dev/null

list() { q -tA -c "SELECT jsonb_agg(i - 'ownCover' ORDER BY i->>'editionId') FROM jsonb_array_elements(public.reading_public_editions()) i"; }
ones() { q -tA -c "SELECT string_agg((public.reading_public_edition(edition_key) - 'ownCover')::text, E'\n' ORDER BY edition_key) FROM public.reading_editions"; }
shape() { q -tA -c "SELECT string_agg(p.oid::regprocedure::text || ':' || md5(prosrc) || ':' || coalesce(proacl::text,'-') || ':' || coalesce(proconfig::text,'-') || ':' || prosecdef, E'\n' ORDER BY p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'"; }
before_shape="$(shape)"; before_list="$(list)"; before_ones="$(ones)"

q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES.sql" >/dev/null
q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES.sql" >/dev/null   # a second apply is harmless
[[ "$(list)" == "$before_list" && "$(ones)" == "$before_ones" ]] || { echo "FAIL: something else changed" >&2; exit 1; }
wrong="$(q -tA -c "SELECT count(*) FROM jsonb_array_elements(public.reading_public_editions()) i
  JOIN public.reading_editions e ON e.edition_key = i->>'editionId' JOIN public.reading_versions v ON v.id = e.published_version_id
  WHERE (i->>'ownCover')::boolean IS DISTINCT FROM (coalesce(v.prep_params->>'useOwnCover' = 'true', false) AND v.cover_key IS NOT NULL)
     OR (public.reading_public_edition(e.edition_key)->>'ownCover') IS DISTINCT FROM (i->>'ownCover')")"
[[ "$wrong" == "0" ]] || { echo "FAIL: ownCover is wrong for $wrong books" >&2; exit 1; }
counts="$(q -tA -c "SELECT count(*) || ' listed, ' || count(*) FILTER (WHERE (i->>'ownCover')::boolean) || ' with their own cover' FROM jsonb_array_elements(public.reading_public_editions()) i")"

q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES_ROLLBACK.sql" >/dev/null
[[ "$(shape)" == "$before_shape" ]] || { echo "FAIL: rollback does not restore the old functions" >&2; exit 1; }
q -c "CREATE OR REPLACE FUNCTION public.reading_public_editions() RETURNS jsonb LANGUAGE sql STABLE AS 'select ''[]''::jsonb'" >/dev/null
if q -f - < "$ROOT/STAGE201_READING_COVER_SOURCES.sql" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi

echo "$counts"
echo "STAGE201 isolated checks passed"
