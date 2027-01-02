#!/bin/bash
# Stage 202 (edit an unlinked reading book, history, restore) on a throwaway local database: a non-admin is refused by
# every function, a linked book's title and author cannot be changed, a save can be taken back, a second apply is
# harmless and the rollback restores the old function. Does not use production. Set PGHOST / PGPORT for another cluster.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="kutadgu_stage202_$$"
CONN=(${PGHOST:+-h "$PGHOST"} ${PGPORT:+-p "$PGPORT"})
pg() { sudo -u postgres psql "${CONN[@]}" "$@"; }
cleanup() { pg -d postgres -q -c "DROP DATABASE IF EXISTS \"${DB}\";" >/dev/null 2>&1 || true; }
trap cleanup EXIT
pg -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DB}\" ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';" >/dev/null
q() { pg -d "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
q -f - < "$ROOT/scripts/stage195-isolated-fixture.sql" >/dev/null

q -c 'DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '\''service_role'\'') THEN CREATE ROLE service_role; END IF; END $$' >/dev/null

# What the fixture does not have: the columns and the history table Stage 202 uses, and the live admin check.
q >/dev/null <<'SQL'
ALTER TABLE public.reading_editions ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.reading_versions ADD COLUMN seq integer NOT NULL DEFAULT 1, ADD COLUMN pages_purged_at timestamptz;
ALTER TABLE public.reading_pages ADD COLUMN zoom_key text, ADD COLUMN fit_key text;
CREATE TABLE public.reading_events (id bigint generated always as identity primary key, edition_id uuid, version_id uuid,
  actor uuid, action text not null, detail jsonb, created_at timestamptz not null default now());
ALTER TABLE public.reading_editions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_editions, public.reading_events FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
  $$ select jsonb_build_object('aal', coalesce(nullif(current_setting('test.aal', true), ''), 'aal2')) $$;
CREATE OR REPLACE FUNCTION public.is_kutadgu_admin() RETURNS boolean LANGUAGE sql STABLE AS
  $$ select coalesce(current_setting('test.admin', true), '') = 'yes' $$;
CREATE OR REPLACE FUNCTION public._reading_require_admin() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_kutadgu_admin() THEN RAISE EXCEPTION 'Admin permission required' USING errcode = '42501'; END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'AAL2 required' USING errcode = '42501'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION public._reading_event(p_edition uuid, p_version uuid, p_action text, p_detail jsonb DEFAULT NULL) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS
  $$ INSERT INTO public.reading_events (edition_id, version_id, actor, action, detail) VALUES (p_edition, p_version, auth.uid(), p_action, p_detail) $$;
CREATE FUNCTION public.reading_admin_get(p_edition_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER AS
  $$ select jsonb_build_object('id', p_edition_id) $$;

-- an unlinked book set to show its own PDF page, with two pages; a linked one; and a shop book with no reading book
INSERT INTO public.reading_editions (id, edition_key, kind, book_id, title, author, cover_url, status, audience, published_version_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'dg-unlinked01', 'digital', NULL, 'Old title', 'Old author', NULL, 'published', 'public', 'bbbbbbbb-0000-0000-0000-000000000001'),
       ('aaaaaaaa-0000-0000-0000-000000000002', 'dg-linked0001', 'digital', (SELECT min(id) FROM public.books), 'Own title', 'Own author', NULL, 'published', 'public', 'bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO public.reading_versions (id, edition_id, version, status, cover_key, prep_params) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'v1', 'prepared', 'reading/x/cover.webp', '{"useOwnCover": true, "fileId": "f"}'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'v1', 'prepared', NULL, '{}');
INSERT INTO public.reading_pages (version_id, page_id, ord, fit_key, zoom_key) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000001', 'p1', 1, 'reading/x/p1/fit.webp', 'reading/x/p1/zoom.webp'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'p2', 2, 'reading/x/p2/fit.webp', NULL);
SQL
sed -n '/FUNCTION public.reading_admin_update_digital/,/^\$function\$;/p' "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" | q -f - >/dev/null

md5() { q -tA -c "SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.reading_admin_update_digital(uuid,text,text,text)'::regprocedure"; }
[[ "$(md5)" == "1f6c8f65c3fa1028a61aadb3255093ac" ]] || { echo "FAIL: the rollback's old function is not the live one: $(md5)" >&2; exit 1; }
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS.sql" >/dev/null
echo "new reading_admin_update_digital md5: $(md5)"
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS.sql" >/dev/null   # a second apply is harmless
q -f - < "$ROOT/scripts/stage202-isolated-cases.sql"
q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql" >/dev/null
[[ "$(md5)" == "1f6c8f65c3fa1028a61aadb3255093ac" ]] || { echo "FAIL: rollback does not restore the old function" >&2; exit 1; }
left="$(q -tA -c "SELECT count(*) FROM pg_proc WHERE proname IN ('reading_admin_details','reading_admin_save_details','reading_admin_restore_details','reading_admin_cover_source','reading_clean_line','reading_details_snapshot','reading_details_source')")"
[[ "$left" == "0" ]] || { echo "FAIL: rollback leaves $left functions" >&2; exit 1; }
q -c "CREATE OR REPLACE FUNCTION public.reading_admin_update_digital(p_edition_id uuid, p_title text, p_author text, p_cover_url text) RETURNS jsonb LANGUAGE sql AS 'select null::jsonb'" >/dev/null
if q -f - < "$ROOT/STAGE202_READING_EDIT_DETAILS.sql" >/dev/null 2>&1; then echo "FAIL: overwrote a changed function" >&2; exit 1; fi
echo "STAGE202 isolated checks passed"
