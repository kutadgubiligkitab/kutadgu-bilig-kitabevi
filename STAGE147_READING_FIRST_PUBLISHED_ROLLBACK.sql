-- Rollback for Stage 147. Restores the Stage 142 list body (no firstPublishedAt), then removes the trigger, its function and the column.
-- The column holds data only for first publication dates; dropping it loses nothing the reading tables did not already record in
-- reading_events. MANUAL REVIEW/APPLY ONLY. Not applied to any database.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.reading_public_editions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at) AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND e.audience = 'public' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

-- Restore the Stage 142 preview list body (no firstPublishedAt).
CREATE OR REPLACE FUNCTION public.reading_preview_editions(p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at) AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND e.audience = 'preview' AND public._reading_preview_ok(p_key) AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

DROP TRIGGER IF EXISTS reading_editions_first_published ON public.reading_editions;
DROP FUNCTION IF EXISTS public._reading_first_published();
ALTER TABLE public.reading_editions DROP COLUMN IF EXISTS first_published_at;
-- The EXECUTE revoke on _reading_first_published() is dropped together with the function (nothing to restore).

COMMIT;
