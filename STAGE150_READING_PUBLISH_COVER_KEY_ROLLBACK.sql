-- Stage 150 ROLLBACK: restores the publish manifest exactly as it was before Stage 150 (cover always reading-pages/<version>/cover.webp).
-- MANUAL REVIEW/APPLY ONLY. Do not run without owner approval. Touches one function only.

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_admin_publish_manifest(p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v public.reading_versions; prefix text; keys text[];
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
  RETURN jsonb_build_object('versionId', v.id, 'version', v.version, 'prefix', prefix, 'coverKey', prefix || 'cover.webp',
                            'pageKeys', to_jsonb(keys), 'pageCount', v.page_count);
END
$function$;

COMMIT;
