-- Stage 147: first publication date for reading editions. ADDITIVE on top of Stages 141-146; touches only reading_* objects.
-- MANUAL REVIEW/APPLY ONLY. This file is NOT applied to any database by the code change that adds it.
--  * reading_editions.first_published_at: the first time an edition was published. reading_editions.published_at is overwritten by every
--    replacement publish, so it cannot say whether an edition is new. This column is set once and never changed afterwards.
--  * Backfill: existing editions get the earliest 'published' / 'auto_published' event from reading_events, or published_at when no
--    such event exists. The backfill only fills rows where first_published_at IS NULL.
--  * Trigger reading_editions_first_published: on insert or update, when first_published_at is still NULL and published_at is set, it
--    copies published_at. Every publish path (including the ones that do not change the version) is covered without rewriting them.
--  * reading_public_editions(): the list also returns 'firstPublishedAt'. The order, filters and every other field stay as in Stage 142.
--  * reading_preview_editions(): the same 'firstPublishedAt' field as the public list (preview Worker).
--  * Nothing here changes audience, publication, visibility or page access.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
  IF to_regclass('public.reading_editions') IS NULL OR to_regprocedure('public.reading_public_editions()') IS NULL THEN
    RAISE EXCEPTION 'Stage 147 needs Stages 141-142 (reading_editions and reading_public_editions) first' USING errcode = '55000';
  END IF;
END
$pre$;

ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS first_published_at timestamptz;

UPDATE public.reading_editions e
   SET first_published_at = coalesce(
         (SELECT min(ev.created_at) FROM public.reading_events ev
           WHERE ev.edition_id = e.id AND ev.action IN ('published', 'auto_published')),
         e.published_at)
 WHERE e.first_published_at IS NULL AND e.published_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public._reading_first_published()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.first_published_at IS NULL AND NEW.published_at IS NOT NULL THEN
    NEW.first_published_at := NEW.published_at;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS reading_editions_first_published ON public.reading_editions;
CREATE TRIGGER reading_editions_first_published
  BEFORE INSERT OR UPDATE OF published_at, first_published_at ON public.reading_editions
  FOR EACH ROW EXECUTE FUNCTION public._reading_first_published();

-- Internal trigger function: no caller (PUBLIC, anon, authenticated) may execute it directly.
REVOKE EXECUTE ON FUNCTION public._reading_first_published() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reading_public_editions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at, 'firstPublishedAt', e.first_published_at) AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND e.audience = 'public' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

-- The preview list (used by the preview Worker) returns the same field, so the new label and the bell work in preview too.
CREATE OR REPLACE FUNCTION public.reading_preview_editions(p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at, 'firstPublishedAt', e.first_published_at) AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND e.audience = 'preview' AND public._reading_preview_ok(p_key) AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

COMMIT;
