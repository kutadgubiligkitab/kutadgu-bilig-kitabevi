-- Stage 148 rollback: removes what STAGE148_READING_ADMIN_PUBLISH_DELETE.sql created. MANUAL REVIEW/APPLY ONLY.
-- Runs in ONE transaction. It REFUSES to run while publish/delete leases are live or storage cleanup tombstones are pending,
-- so no preview file cleanup is lost. It does NOT restore data that a delete already removed.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_storage_cleanup WHERE state = 'pending') THEN
    RAISE EXCEPTION 'Pending storage cleanup records exist. Finish them, or export reading_storage_cleanup rows, before rolling back.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE until > now()) THEN
    RAISE EXCEPTION 'A publish or delete lease is live. Wait for it to expire, then roll back.';
  END IF;
END
$$;
DROP TRIGGER IF EXISTS reading_pages_protect ON public.reading_pages;
DROP TRIGGER IF EXISTS reading_versions_protect ON public.reading_versions;
DROP TRIGGER IF EXISTS reading_editions_protect ON public.reading_editions;
DROP FUNCTION IF EXISTS public._reading_protect_pages();
DROP FUNCTION IF EXISTS public._reading_protect_versions();
DROP FUNCTION IF EXISTS public._reading_protect_editions();
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_failed(uuid, text);
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_done(uuid);
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_get(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_delete_preview_edition(uuid);
DROP FUNCTION IF EXISTS public.reading_publish_release(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_publish_revert(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_publish_mark_public(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_publish_record(uuid, uuid, text, text, integer, jsonb);
DROP FUNCTION IF EXISTS public.reading_publish_begin(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_publish_state(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_publish_manifest(uuid);
DROP FUNCTION IF EXISTS public._reading_lease_check(uuid, uuid);
DROP FUNCTION IF EXISTS public._reading_lease_take(uuid);
DROP TABLE IF EXISTS public.reading_storage_cleanup;
DROP TABLE IF EXISTS public.reading_edition_leases;
DROP TABLE IF EXISTS public.reading_publish_jobs;
COMMIT;
