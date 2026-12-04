-- Stage 142: preview/public separation for free reading. MANUAL REVIEW/APPLY ONLY. Additive on top of Stage 141.
-- Adds reading_editions.audience ('preview' default, fail-safe | 'public'). The ordinary anonymous reading RPCs (reading_public_*) return
-- ONLY audience = 'public'. Preview editions are reachable only through reading_preview_* RPCs that require a preview key whose SHA-256 is
-- stored in reading_preview_keys (the key itself is held only by a preview Worker as a secret) or through the admin (AAL2) preview RPCs.
-- Touches only reading_* objects (all created by Stage 141): no existing store object is altered.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regclass('public.reading_editions') IS NULL THEN RAISE EXCEPTION 'Stage 142 requires Stage 141'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='reading_editions' AND column_name='audience') THEN RAISE EXCEPTION 'Stage 142 is already applied'; END IF;
END
$pre$;

ALTER TABLE public.reading_editions ADD COLUMN audience text NOT NULL DEFAULT 'preview' CHECK (audience IN ('preview', 'public'));

CREATE TABLE public.reading_preview_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  key_sha256 text NOT NULL UNIQUE CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.reading_preview_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_preview_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_preview_keys FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._reading_preview_ok(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT p_key IS NOT NULL AND char_length(p_key) >= 32 AND EXISTS (SELECT 1 FROM public.reading_preview_keys k WHERE k.active AND k.key_sha256 = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) $$;
REVOKE ALL ON FUNCTION public._reading_preview_ok(text) FROM PUBLIC, anon, authenticated, service_role;

-- Admin (AAL2) chooses the audience. Never while published: hide first, so an edition cannot silently move into or out of the public catalog.
CREATE FUNCTION public.reading_admin_set_audience(p_edition_id uuid, p_audience text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  IF p_audience IS NULL OR p_audience NOT IN ('preview', 'public') THEN RAISE EXCEPTION 'Unknown audience' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.status = 'published' AND e.audience <> p_audience THEN RAISE EXCEPTION 'Hide the edition before changing its audience' USING errcode = '55006'; END IF;
  UPDATE public.reading_editions SET audience = p_audience, updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'audience_set', jsonb_build_object('audience', p_audience));
  RETURN public.reading_admin_get(e.id);
END
$$;

-- Replaced Stage 141 functions (same signatures; audience added).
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
      'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience,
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
        'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience, 'updatedAt', e.updated_at,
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
    WHERE e.status = 'published' AND e.audience = 'public' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

CREATE OR REPLACE FUNCTION public.reading_public_edition(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published' AND audience = 'public';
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
    AND e.audience = 'public'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

-- New key-gated preview reads.
CREATE FUNCTION public.reading_preview_editions(p_key text)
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

CREATE FUNCTION public.reading_preview_edition(p_key text, p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb;
BEGIN
  IF NOT public._reading_preview_ok(p_key) THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published' AND audience = 'preview';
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

CREATE FUNCTION public.reading_preview_asset(p_key text, p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'preview' AND public._reading_preview_ok(p_key)
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.reading_admin_set_audience(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_preview_editions(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_preview_edition(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_preview_asset(text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_set_audience(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reading_preview_editions(text), public.reading_preview_edition(text, text), public.reading_preview_asset(text, text, text, text, text) TO anon, authenticated;
-- The replaced functions keep their existing grants (CREATE OR REPLACE does not change privileges).

COMMIT;
