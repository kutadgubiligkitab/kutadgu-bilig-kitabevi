-- Stage 154: the owner can leave PDF pages out of a reading book and choose the cover page.
-- ONE new function; no table, column or existing function changes. Apply in ONE transaction (this file is BEGIN ... COMMIT).
-- Rollback: STAGE154_READING_PAGE_SELECTION_ROLLBACK.sql. Safe to run again.
--
-- reading_admin_set_prep_params stores {"excludePages":[...],"coverPage":n} in reading_versions.prep_params, which
-- reading_runner_claim already hands to the preparation runner. Page numbers are those of the uploaded PDF. It is accepted
-- only while the version is still uploading, so a queued or running preparation can never change under the runner.

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_admin_set_prep_params(p_version_id uuid, p_exclude integer[], p_cover_page integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; ex integer[]; params jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  IF v.status <> 'uploading' THEN RAISE EXCEPTION 'Pages can be chosen only while the PDF is uploading' USING errcode = '55006'; END IF;
  SELECT coalesce(array_agg(DISTINCT n ORDER BY n), '{}') INTO ex FROM unnest(coalesce(p_exclude, '{}'::integer[])) AS n WHERE n IS NOT NULL;
  IF cardinality(ex) > 4999 OR EXISTS (SELECT 1 FROM unnest(ex) AS n WHERE n < 1 OR n > 5000) THEN
    RAISE EXCEPTION 'Invalid page list' USING errcode = '22023';
  END IF;
  IF p_cover_page IS NOT NULL AND (p_cover_page < 1 OR p_cover_page > 5000 OR p_cover_page = ANY (ex)) THEN
    RAISE EXCEPTION 'Invalid cover page' USING errcode = '22023';
  END IF;
  params := (v.prep_params - 'excludePages' - 'coverPage') || jsonb_strip_nulls(jsonb_build_object(
    'excludePages', CASE WHEN cardinality(ex) > 0 THEN to_jsonb(ex) END, 'coverPage', p_cover_page));
  UPDATE public.reading_versions SET prep_params = params, updated_at = now() WHERE id = v.id;
  RETURN jsonb_build_object('versionId', v.id, 'excluded', cardinality(ex), 'coverPage', p_cover_page);
END
$$;

REVOKE ALL ON FUNCTION public.reading_admin_set_prep_params(uuid, integer[], integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_set_prep_params(uuid, integer[], integer) TO authenticated;

COMMIT;
