-- Stage 148 rollback: removes what STAGE148_READING_ADMIN_PUBLISH_DELETE.sql created. MANUAL REVIEW/APPLY ONLY.
-- Does NOT restore data: a preview edition deleted through reading_admin_delete_preview_edition stays deleted.
-- Before rolling back, finish or record any pending storage cleanup (reading_storage_cleanup rows with state 'pending').
-- Dropping the trigger removes the protection of dg-e52331f985 from SQL; the Stage 142 rules still apply to the rest.
BEGIN;
LOCK TABLE public.reading_storage_cleanup, public.reading_publish_jobs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_storage_cleanup WHERE state = 'pending')
    OR EXISTS (SELECT 1 FROM public.reading_publish_jobs WHERE state IN ('public', 'cleanup_pending')) THEN
    RAISE EXCEPTION 'Finish or archive pending reading cleanup before rollback';
  END IF;
END
$$;
DROP TRIGGER IF EXISTS reading_protect_version ON public.reading_versions;
DROP TRIGGER IF EXISTS reading_protect_page ON public.reading_pages;
DROP FUNCTION IF EXISTS public._reading_protect_edition_assets();
DROP FUNCTION IF EXISTS public.reading_admin_authorize_operations();
DROP FUNCTION IF EXISTS public.reading_publish_inventory(uuid, uuid);
DROP TRIGGER IF EXISTS reading_editions_protect ON public.reading_editions;
DROP FUNCTION IF EXISTS public._reading_protect_editions();
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_failed(uuid, text);
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_done(uuid);
DROP FUNCTION IF EXISTS public.reading_storage_cleanup_get(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_delete_preview_edition(uuid);
DROP FUNCTION IF EXISTS public.reading_delete_plan(uuid);
DROP FUNCTION IF EXISTS public.reading_publish_revert(uuid);
DROP FUNCTION IF EXISTS public.reading_publish_mark_public(uuid);
DROP FUNCTION IF EXISTS public.reading_publish_record(uuid, text, text, integer, jsonb);
DROP FUNCTION IF EXISTS public.reading_publish_begin(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_admin_publish_manifest(uuid);
DROP TABLE IF EXISTS public.reading_storage_cleanup;
DROP TABLE IF EXISTS public.reading_publish_jobs;

COMMIT;
