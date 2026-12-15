-- Stage 150: publish manifest uses the stored cover key. ONE function changes: public.reading_admin_publish_manifest.
-- MANUAL REVIEW/APPLY ONLY. The code change that adds this file does NOT apply it. Apply in ONE transaction (this file is BEGIN ... COMMIT).
-- Do not apply to the shared database without owner approval. Rollback: STAGE150_READING_PUBLISH_COVER_KEY_ROLLBACK.sql.
--
-- Why: the prepare runner writes the cover to reading-pages/<version>/<attempt>/cover.webp and stores that path in
-- reading_versions.cover_key. The manifest built reading-pages/<version>/cover.webp, so the publish check always reported
-- source_incomplete (bk-457 and bk-714, 23:20 on the production admin).
--
-- Change: coverKey is the stored cover_key when it sits under the version's own prefix; otherwise the old path (fallback).
-- Nothing else changes: same checks, same return keys, same grants (the function keeps its existing service_role-only grant).

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_admin_publish_manifest(p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v public.reading_versions; prefix text; keys text[]; cover text;
BEGIN
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id;
  IF NOT FOUND OR v.status <> 'prepared' THEN RAISE EXCEPTION 'Only a prepared version can be published' USING errcode = '55006'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_editions e WHERE e.published_version_id = v.id) THEN
    RAISE EXCEPTION 'Only the published version can be published' USING errcode = '55006';
  END IF;
  prefix := 'reading-pages/' || v.id || '/';
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO keys FROM (
    SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
    UNION
    SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL
  ) x;
  -- The stored cover (written by the prepare run) wins when it is under this version's prefix; otherwise the old path.
  cover := prefix || 'cover.webp';
  IF v.cover_key IS NOT NULL AND left(v.cover_key, length(prefix)) = prefix THEN cover := v.cover_key; END IF;
  RETURN jsonb_build_object('versionId', v.id, 'version', v.version, 'prefix', prefix, 'coverKey', cover,
                            'pageKeys', to_jsonb(keys), 'pageCount', v.page_count);
END
$function$;

COMMIT;
