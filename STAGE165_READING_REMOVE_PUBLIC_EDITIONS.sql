-- Stage 165: ONE-TIME removal of two public free-reading editions, bk-457 and dg-e52331f985, at the owner's request.
-- The admin button deletes preview editions only, and that rule stays. This runs once, by hand, in one transaction.
--
--  * Deletes ONLY these two editions. Versions, pages, jobs, uploads, permissions, leases, events and view stats go with them
--    (ON DELETE CASCADE). Books, the reading notice, preview keys and runner tokens are not touched.
--  * Writes the same reading_storage_cleanup tombstone as a normal delete, so their stored files are queued for removal.
--  * Removes the protection that existed only for dg-e52331f985, because that edition no longer exists. The rule that an edition
--    becomes public only by a verified publish stays.
--  * Stops without changing anything if an edition outside the four known ones exists, or if the two are not exactly as expected.
--
-- Rollback: STAGE165_READING_REMOVE_PUBLIC_EDITIONS_ROLLBACK.sql restores the protection. It cannot restore deleted data.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_editions WHERE edition_key NOT IN ('bk-457', 'bk-475', 'bk-714', 'dg-e52331f985')) THEN
    RAISE EXCEPTION 'An unexpected reading edition exists; nothing was deleted';
  END IF;
  IF (SELECT count(*) FROM public.reading_editions WHERE (id, edition_key) IN (
        ('9bae9c76-bfb3-48f6-8aa5-cdc77aaf4421'::uuid, 'bk-457'), ('9a24c3c7-7346-4a7c-bb4d-70cbe1faf658'::uuid, 'dg-e52331f985'))) <> 2 THEN
    RAISE EXCEPTION 'The two editions are not as expected; nothing was deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE until > now()) THEN
    RAISE EXCEPTION 'A publish or delete is running; nothing was deleted';
  END IF;
END
$guard$;

-- ---------- remove the protection that was only for dg-e52331f985 ----------

CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.audience = 'public' AND OLD.audience IS DISTINCT FROM 'public' THEN
    IF coalesce(current_setting('kutadgu.publish_job', true), '') = '' THEN
      RAISE EXCEPTION 'An edition can be made public only by a verified publish' USING errcode = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS reading_versions_protect ON public.reading_versions;
DROP FUNCTION IF EXISTS public._reading_protect_versions();
DROP TRIGGER IF EXISTS reading_pages_protect ON public.reading_pages;
DROP FUNCTION IF EXISTS public._reading_protect_pages();

-- ---------- queue the files, then delete ----------

INSERT INTO public.reading_storage_cleanup (edition_id, edition_key, version_ids)
SELECT e.id, e.edition_key, coalesce(array_agg(v.id) FILTER (WHERE v.id IS NOT NULL), '{}')
FROM public.reading_editions e LEFT JOIN public.reading_versions v ON v.edition_id = e.id
WHERE e.id IN ('9bae9c76-bfb3-48f6-8aa5-cdc77aaf4421', '9a24c3c7-7346-4a7c-bb4d-70cbe1faf658')
GROUP BY e.id, e.edition_key;

DELETE FROM public.reading_editions
WHERE (id, edition_key) IN (
  ('9bae9c76-bfb3-48f6-8aa5-cdc77aaf4421'::uuid, 'bk-457'), ('9a24c3c7-7346-4a7c-bb4d-70cbe1faf658'::uuid, 'dg-e52331f985'));

COMMIT;
