-- Stage 142 rollback: restores the Stage 141 versions of the five replaced functions and removes the audience column and preview-key objects.
-- Touches only reading_* objects. MANUAL REVIEW/APPLY ONLY. WARNING: after this, every edition is visible through reading_public_* again if it
-- is published, so hide preview editions first.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
CREATE OR REPLACE FUNCTION public.reading_admin_get(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; perm public.reading_permissions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id;
  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status,
      'publishedVersionId', e.published_version_id, 'previousVersionId', e.previous_version_id,
      'publishedAt', e.published_at, 'hiddenAt', e.hidden_at, 'createdAt', e.created_at,
      'digital', CASE WHEN e.kind = 'digital' THEN jsonb_build_object('title', e.title, 'author', e.author, 'cover', e.cover_url) ELSE NULL END,
      'meta', public._reading_meta(e)
    ),
    'permission', CASE WHEN perm.edition_id IS NULL THEN NULL ELSE jsonb_build_object(
      'rightsHolder', perm.rights_holder, 'basis', perm.basis, 'note', perm.evidence_note, 'evidenceKey', perm.evidence_key,
      'confirmed', perm.confirmed_at IS NOT NULL, 'confirmedAt', perm.confirmed_at) END,
    'versions', coalesce((SELECT jsonb_agg(public._reading_version_json(v, e) ORDER BY v.seq DESC) FROM public.reading_versions v WHERE v.edition_id = e.id), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('at', ev.created_at, 'action', ev.action, 'versionId', ev.version_id, 'detail', ev.detail) ORDER BY ev.id DESC)
                         FROM (SELECT * FROM public.reading_events WHERE edition_id = e.id ORDER BY id DESC LIMIT 100) ev), '[]'::jsonb)
  );
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_list(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((
    SELECT jsonb_agg(row ORDER BY (row->>'updatedAt') DESC) FROM (
      SELECT jsonb_build_object(
        'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'updatedAt', e.updated_at,
        'title', coalesce(public._reading_meta(e)->>'title', e.title, (SELECT b.title FROM public.books b WHERE b.id = e.book_id)),
        'author', coalesce(public._reading_meta(e)->>'author', e.author, (SELECT b.author FROM public.books b WHERE b.id = e.book_id)),
        'publishedVersion', (SELECT v.version FROM public.reading_versions v WHERE v.id = e.published_version_id),
        'latestStatus', (SELECT v.status FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status NOT IN ('discarded', 'purged') ORDER BY v.seq DESC LIMIT 1),
        'versions', (SELECT count(*) FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status NOT IN ('discarded', 'purged')),
        'permissionConfirmed', coalesce((SELECT p.confirmed_at IS NOT NULL FROM public.reading_permissions p WHERE p.edition_id = e.id), false)
      ) AS row
      FROM public.reading_editions e ORDER BY e.updated_at DESC LIMIT greatest(1, least(coalesce(p_limit, 100), 500)) OFFSET greatest(0, coalesce(p_offset, 0))
    ) s), '[]'::jsonb);
END
$$;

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
    WHERE e.status = 'published' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

CREATE OR REPLACE FUNCTION public.reading_public_edition(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id AND status = 'prepared' AND verified_at IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  m := public._reading_meta(e);
  IF m IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover', 'bookId', m->'bookId', 'pageCount', v.page_count,
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank,
                         'fit', jsonb_build_object('w', p.fit_width, 'h', p.fit_height),
                         'zoom', CASE WHEN p.zoom_key IS NULL THEN NULL ELSE jsonb_build_object('w', p.zoom_width, 'h', p.zoom_height) END) ORDER BY p.ord)
                       FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

DROP FUNCTION IF EXISTS public.reading_preview_asset(text, text, text, text, text);
DROP FUNCTION IF EXISTS public.reading_preview_edition(text, text);
DROP FUNCTION IF EXISTS public.reading_preview_editions(text);
DROP FUNCTION IF EXISTS public.reading_admin_set_audience(uuid, text);
DROP FUNCTION IF EXISTS public._reading_preview_ok(text);
DROP TABLE IF EXISTS public.reading_preview_keys;
ALTER TABLE public.reading_editions DROP COLUMN IF EXISTS audience;
COMMIT;
