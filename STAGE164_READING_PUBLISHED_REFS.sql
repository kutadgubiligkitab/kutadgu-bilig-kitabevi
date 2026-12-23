-- Stage 164: the check that runs before a preview delete. Touches only reading objects.
--
-- The Worker used to read public.reading_editions directly with the service key. service_role has no select right on that table
-- (the reading tables are reached only through SECURITY DEFINER functions), so the check answered 403 and every delete was
-- refused. This function does the same read inside the database. It is EXECUTE-able by service_role only; no table grant is added.
--
-- Returns a JSON array of {edition_key, published_version_id}: OTHER editions whose published version is one of p_version_ids.
-- Rollback: STAGE164_READING_PUBLISHED_REFS_ROLLBACK.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_admin_published_refs(p_version_ids uuid[], p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('edition_key', e.edition_key, 'published_version_id', e.published_version_id)), '[]'::jsonb)
  FROM public.reading_editions e
  WHERE e.published_version_id = ANY (p_version_ids) AND e.id <> p_edition_id
$$;

REVOKE ALL ON FUNCTION public.reading_admin_published_refs(uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_admin_published_refs(uuid[], uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
