-- Rollback of Stage 171. Removes the new delete and cleanup-list functions and puts the cleanup read back as Stage 148 had it.
-- Books already deleted stay deleted. An unfinished file cleanup would be
-- lost track of, so this refuses while one exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_storage_cleanup WHERE state = 'pending') THEN
    RAISE EXCEPTION 'A storage cleanup is unfinished; wait for it, then roll back';
  END IF;
END
$guard$;

DROP FUNCTION IF EXISTS public.reading_admin_delete_edition(uuid);
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_pending(integer);

CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_get(p_cleanup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c public.reading_storage_cleanup;
BEGIN
  SELECT * INTO c FROM public.reading_storage_cleanup WHERE id = p_cleanup_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cleanup record not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('cleanupId', c.id, 'editionKey', c.edition_key, 'versionIds', to_jsonb(c.version_ids), 'state', c.state, 'attempts', c.attempts);
END
$$;

ALTER TABLE public.reading_storage_cleanup DROP COLUMN IF EXISTS cover_url;

NOTIFY pgrst, 'reload schema';
COMMIT;
