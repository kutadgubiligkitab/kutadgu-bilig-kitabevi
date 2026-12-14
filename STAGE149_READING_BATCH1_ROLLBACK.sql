-- Stage 149 rollback: removes what STAGE149_READING_BATCH1.sql added, and restores the exact Stage 141-148 definitions of everything
-- it replaced (taken from those stage files). MANUAL REVIEW/APPLY ONLY. Runs in ONE transaction. It does NOT restore reader
-- counts: export private.reading_view_sessions and public.reading_view_stats first if you need them.
BEGIN;
LOCK TABLE public.reading_editions, public.reading_view_stats IN ACCESS EXCLUSIVE MODE;

-- Restore the Stage 148 trigger, Stage 144 admin progress, Stage 147 editions lists, Stage 146 assets (each without Stage 149 changes).
CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.edition_key = 'dg-e52331f985' AND (
       NEW.audience IS DISTINCT FROM OLD.audience OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.published_version_id IS DISTINCT FROM OLD.published_version_id OR NEW.previous_version_id IS DISTINCT FROM OLD.previous_version_id
    OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.book_id IS DISTINCT FROM OLD.book_id OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.author IS DISTINCT FROM OLD.author OR NEW.cover_url IS DISTINCT FROM OLD.cover_url OR NEW.edition_key IS DISTINCT FROM OLD.edition_key
  ) THEN
    RAISE EXCEPTION 'Protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  IF NEW.audience = 'public' AND OLD.audience IS DISTINCT FROM 'public' THEN
    IF coalesce(current_setting('kutadgu.publish_job', true), '') = '' THEN
      RAISE EXCEPTION 'An edition can be made public only by a verified publish' USING errcode = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public._reading_progress_json(p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'editionId', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience,
    'title', coalesce(public._reading_meta(e)->>'title', e.title, (SELECT b.title FROM public.books b WHERE b.id = e.book_id)),
    'author', coalesce(public._reading_meta(e)->>'author', e.author, (SELECT b.author FROM public.books b WHERE b.id = e.book_id)),
    'cover', public._reading_meta(e)->>'cover',
    'intent', e.publish_intent_at IS NOT NULL,
    'permissionConfirmed', coalesce((SELECT p.confirmed_at IS NOT NULL FROM public.reading_permissions p WHERE p.edition_id = e.id), false),
    'published', e.status = 'published' AND e.published_version_id IS NOT NULL,
    'version', (SELECT jsonb_build_object('id', v.id, 'version', v.version, 'seq', v.seq, 'status', v.status, 'pageCount', v.page_count,
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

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

CREATE OR REPLACE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN p_variant = 'cover' THEN v.cover_key ELSE CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  LEFT JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id AND p_variant <> 'cover'
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'public'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
    AND ((p_variant = 'cover' AND v.cover_key IS NOT NULL) OR (p_variant <> 'cover' AND p.page_id IS NOT NULL))
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_asset(p_key text, p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN p_variant = 'cover' THEN v.cover_key ELSE CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  LEFT JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id AND p_variant <> 'cover'
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'preview' AND public._reading_preview_ok(p_key)
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
    AND ((p_variant = 'cover' AND v.cover_key IS NOT NULL) OR (p_variant <> 'cover' AND p.page_id IS NOT NULL))
$$;

DROP FUNCTION IF EXISTS public.reading_admin_notice();
DROP FUNCTION IF EXISTS public.reading_admin_lock(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.reading_admin_set_notice(boolean, text);
DROP FUNCTION IF EXISTS public.reading_public_notice();
DROP FUNCTION IF EXISTS public.reading_record_view(text, text);
DROP TABLE IF EXISTS public.reading_notice;
DROP TABLE IF EXISTS public.reading_view_stats;
DROP TABLE IF EXISTS private.reading_view_sessions;

ALTER TABLE public.reading_editions
  DROP COLUMN IF EXISTS locked,
  DROP COLUMN IF EXISTS locked_note,
  DROP COLUMN IF EXISTS locked_at,
  DROP COLUMN IF EXISTS locked_by;

COMMIT;
