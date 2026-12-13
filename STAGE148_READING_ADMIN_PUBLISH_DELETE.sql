-- Stage 148: admin publish and delete for free-reading editions (service-only operations). ADDITIVE on top of Stages 141-147.
-- MANUAL REVIEW/APPLY ONLY. The code change that adds this file does NOT apply it to any database.
-- Touches only reading_* objects. Never run against the shared database before the owner approves; test on a Supabase test branch first.
--
-- What it adds:
--  * reading_publish_jobs: the persisted state of each publish (copying, verified, public, rolled_back, cleanup_pending, done, failed).
--  * reading_storage_cleanup: a tombstone holding the version ids of a deleted preview edition. It is written in the SAME transaction
--    as the delete, BEFORE the edition row is removed, so a failed file cleanup can be retried. It is kept until cleanup is confirmed.
--  * reading_admin_publish_manifest(version): the page and zoom keys the database expects, plus the cover key.
--  * reading_publish_begin / reading_publish_record / reading_publish_mark_public / reading_publish_revert: the only route that makes
--    a preview edition public. mark_public requires a job that is verified and still matches the published version.
--  * reading_admin_delete_preview_edition (replaces the Stage 148 draft): refuses public and protected editions, writes the tombstone first.
--  * reading_storage_cleanup_get / _done / _failed: retry support for file cleanup.
--  * Triggers on reading_editions: dg-e52331f985 and its served assets are immutable by any SQL path, and no edition can
--    become public except through reading_publish_mark_public.
--
-- Not included: no free "change audience" RPC. Existing Stage 142 reading_admin_set_audience still works for preview, but a move to
-- public now fails with 42501 (it is not a verified publish).
--
-- ROLLBACK does NOT restore data. Deleting a preview edition through reading_admin_delete_preview_edition removes its row
-- and cascades its versions and pages; the rollback file drops the functions, tables and triggers but cannot bring that data back.
-- Rollback file: STAGE148_READING_ADMIN_PUBLISH_DELETE_ROLLBACK.sql

BEGIN;

-- The Worker uses the caller JWT here before using its server credential.
CREATE FUNCTION public.reading_admin_authorize_operations()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_authorize_operations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reading_admin_authorize_operations() TO authenticated;

CREATE TABLE IF NOT EXISTS public.reading_publish_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.reading_versions(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('copying', 'verified', 'public', 'rolled_back', 'cleanup_pending', 'done', 'failed')),
  detail text,
  inventory jsonb,
  promoted boolean NOT NULL DEFAULT false,
  files integer CHECK (files IS NULL OR files >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS reading_publish_jobs_open_idx ON public.reading_publish_jobs (edition_id, version_id)
  WHERE state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed');
ALTER TABLE public.reading_publish_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_publish_jobs FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.reading_storage_cleanup (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL UNIQUE,
  edition_key text NOT NULL,
  version_ids uuid[] NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
ALTER TABLE public.reading_storage_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_storage_cleanup FROM PUBLIC, anon, authenticated, service_role;

-- Protected edition and the public-only-through-verified-publish rule. Runs for every write to reading_editions.
CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.edition_key = 'dg-e52331f985' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  IF (NEW.audience, NEW.status, NEW.published_version_id) IS DISTINCT FROM
     (OLD.audience, OLD.status, OLD.published_version_id) AND EXISTS (
    SELECT 1 FROM public.reading_publish_jobs j WHERE j.edition_id = OLD.id
      AND (j.state = 'cleanup_pending' OR (j.state = 'public' AND j.promoted))
  ) THEN RAISE EXCEPTION 'Finish the reading publish job before changing its edition' USING errcode = '55006'; END IF;
  IF NEW.audience = 'public' AND OLD.audience IS DISTINCT FROM 'public' THEN
    IF coalesce(current_setting('kutadgu.publish_job', true), '') = '' THEN
      RAISE EXCEPTION 'An edition can be made public only by a verified publish' USING errcode = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_editions() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS reading_editions_protect ON public.reading_editions;
CREATE TRIGGER reading_editions_protect BEFORE UPDATE OR DELETE ON public.reading_editions
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_editions();

-- The served version and its pages are immutable too.
CREATE FUNCTION public._reading_protect_edition_assets()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE old_row jsonb; new_row jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
  IF EXISTS (
    SELECT 1 FROM public.reading_editions e
    WHERE e.edition_key = 'dg-e52331f985' AND (
      e.published_version_id::text IN (old_row->>'version_id', new_row->>'version_id')
      OR (TG_TABLE_NAME = 'reading_versions' AND
          e.published_version_id::text IN (old_row->>'id', new_row->>'id'))
    )
  ) THEN RAISE EXCEPTION 'Protected public edition assets cannot be changed' USING errcode = '42501'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_edition_assets() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER reading_protect_version BEFORE UPDATE OR DELETE ON public.reading_versions
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_edition_assets();
CREATE TRIGGER reading_protect_page BEFORE INSERT OR UPDATE OR DELETE ON public.reading_pages
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_edition_assets();

-- Read-only lookup used by the common plan, including after partial cleanup.
CREATE FUNCTION public.reading_publish_inventory(p_edition_id uuid, p_version_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('inventory', inventory, 'state', state)
  FROM public.reading_publish_jobs
  WHERE edition_id = p_edition_id AND version_id = p_version_id AND inventory IS NOT NULL
    AND state IN ('verified', 'public', 'cleanup_pending', 'done')
  ORDER BY created_at DESC LIMIT 1
$$;

-- The page, zoom and cover keys the database expects for the published version of an edition.
CREATE OR REPLACE FUNCTION public.reading_admin_publish_manifest(p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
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
$$;

-- Starts (or resumes) the publish job for the published version. Writes nothing to storage.
CREATE OR REPLACE FUNCTION public.reading_publish_begin(p_edition_id uuid, p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; j public.reading_publish_jobs;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition' USING errcode = '42501'; END IF;
  IF e.status <> 'published' THEN RAISE EXCEPTION 'Publish the edition before making it public' USING errcode = '55006'; END IF;
  IF e.published_version_id IS DISTINCT FROM p_expected_version_id THEN RAISE EXCEPTION 'The published version changed' USING errcode = '55006'; END IF;
  SELECT * INTO j FROM public.reading_publish_jobs
    WHERE edition_id = e.id AND version_id = p_expected_version_id AND state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed', 'done')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.reading_publish_jobs (edition_id, version_id, state)
      VALUES (e.id, p_expected_version_id, CASE WHEN e.audience = 'public' THEN 'public' ELSE 'copying' END)
      RETURNING * INTO j;
  ELSIF j.state = 'failed' THEN
    UPDATE public.reading_publish_jobs SET state = 'copying', detail = NULL, updated_at = now() WHERE id = j.id RETURNING * INTO j;
  END IF;
  RETURN jsonb_build_object('jobId', j.id, 'state', j.state, 'editionKey', e.edition_key, 'audience', e.audience, 'versionId', e.published_version_id, 'promoted', j.promoted);
END
$$;

-- Records a step result. Allowed moves: copying -> verified | failed; public -> cleanup_pending | done; cleanup_pending -> done | cleanup_pending.
CREATE OR REPLACE FUNCTION public.reading_publish_record(p_job_id uuid, p_state text, p_detail text, p_files integer, p_inventory jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; expected text[]; supplied text[];
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  IF NOT (
       (p_state = 'verified' AND j.state = 'copying')
    OR (p_state = 'failed' AND j.state IN ('copying', 'verified'))
    OR (p_state = 'cleanup_pending' AND j.state IN ('public', 'cleanup_pending'))
    OR (p_state = 'done' AND j.state IN ('public', 'cleanup_pending'))
  ) THEN RAISE EXCEPTION 'Publish job state cannot move from % to %', j.state, p_state USING errcode = '55006'; END IF;
  IF p_state = 'cleanup_pending' THEN
    PERFORM 1 FROM public.reading_editions
      WHERE id = j.edition_id AND published_version_id = j.version_id AND status = 'published' AND audience = 'public'
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'The published version changed' USING errcode = '55006'; END IF;
  END IF;
  IF p_state IN ('verified', 'public') THEN
    IF jsonb_typeof(p_inventory) IS DISTINCT FROM 'object' OR p_inventory = '{}'::jsonb OR EXISTS (
      SELECT 1 FROM jsonb_each_text(p_inventory) f WHERE
      strpos(f.key, 'reading-pages/' || j.version_id || '/') <> 1 OR f.value !~ '^[a-f0-9]{32}$' OR f.value IS NULL
    ) THEN RAISE EXCEPTION 'Invalid verified inventory' USING errcode = '22023'; END IF;
    SELECT array_agg(k ORDER BY k) INTO expected FROM (
      SELECT fit_key AS k FROM public.reading_pages WHERE version_id = j.version_id
      UNION SELECT zoom_key FROM public.reading_pages WHERE version_id = j.version_id AND zoom_key IS NOT NULL
      UNION SELECT 'reading-pages/' || j.version_id || '/cover.webp'
    ) files;
    SELECT array_agg(k ORDER BY k) INTO supplied FROM jsonb_object_keys(p_inventory) AS keys(k);
    IF supplied IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Verified inventory does not match the published manifest' USING errcode = '55006';
    END IF;
  END IF;
  UPDATE public.reading_publish_jobs
    SET inventory = coalesce(p_inventory, inventory), state = p_state, detail = left(p_detail, 500), files = coalesce(p_files, files), updated_at = now()
    WHERE id = j.id;
  RETURN jsonb_build_object('jobId', j.id, 'state', p_state);
END
$$;

-- The only route to public. Requires a verified job whose version is still the published one.
CREATE OR REPLACE FUNCTION public.reading_publish_mark_public(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; e public.reading_editions;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  IF j.inventory IS NULL OR j.state NOT IN ('verified', 'public', 'cleanup_pending') THEN RAISE EXCEPTION 'Verify the copy before making the edition public' USING errcode = '55006'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = j.edition_id FOR UPDATE;
  IF e.status <> 'published' OR e.published_version_id IS DISTINCT FROM j.version_id THEN
    RAISE EXCEPTION 'The published version changed' USING errcode = '55006';
  END IF;
  IF e.audience <> 'public' THEN
    PERFORM set_config('kutadgu.publish_job', j.id::text, true);
    UPDATE public.reading_editions SET audience = 'public', updated_at = now() WHERE id = e.id;
    PERFORM public._reading_event(e.id, j.version_id, 'audience_changed', jsonb_build_object('audience', 'public', 'publishJob', j.id));
  END IF;
  UPDATE public.reading_publish_jobs
    SET state = CASE WHEN state = 'verified' THEN 'public' ELSE state END,
        promoted = promoted OR e.audience <> 'public', updated_at = now() WHERE id = j.id;
  RETURN jsonb_build_object('jobId', j.id, 'audience', 'public', 'editionKey', e.edition_key);
END
$$;

-- Puts a public edition back to preview after its public check failed. Never for the protected edition.
CREATE OR REPLACE FUNCTION public.reading_publish_revert(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; e public.reading_editions;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  IF j.state <> 'public' OR NOT j.promoted THEN RAISE EXCEPTION 'Only a public job can be reverted' USING errcode = '55006'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = j.edition_id FOR UPDATE;
  IF e.edition_key = 'dg-e52331f985' OR e.status <> 'published' OR e.published_version_id IS DISTINCT FROM j.version_id THEN RAISE EXCEPTION 'Edition cannot be reverted' USING errcode = '42501'; END IF;
  UPDATE public.reading_publish_jobs SET state = 'rolled_back', detail = 'public verification failed', updated_at = now() WHERE id = j.id;
  UPDATE public.reading_editions SET audience = 'preview', updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, j.version_id, 'audience_changed', jsonb_build_object('audience', 'preview', 'publishJob', j.id, 'reason', 'public_verify_failed'));
  RETURN jsonb_build_object('jobId', j.id, 'audience', 'preview', 'editionKey', e.edition_key);
END
$$;

-- Shared version/tombstone plan for the dry run and locked delete.
CREATE FUNCTION public.reading_delete_plan(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; t public.reading_storage_cleanup;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN
    SELECT * INTO t FROM public.reading_storage_cleanup WHERE edition_id = p_edition_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
    RETURN jsonb_build_object('editionKey', t.edition_key, 'cleanupId', t.id, 'versionIds', to_jsonb(t.version_ids), 'state', t.state);
  END IF;
  IF e.edition_key = 'dg-e52331f985' OR e.audience <> 'preview' THEN
    RAISE EXCEPTION 'Only a preview edition can be deleted' USING errcode = '42501';
  END IF;
  RETURN jsonb_build_object('editionKey', e.edition_key, 'versionIds', (
    SELECT coalesce(jsonb_agg(v.id ORDER BY v.id), '[]'::jsonb) FROM public.reading_versions v WHERE v.edition_id = e.id
  ));
END
$$;
REVOKE ALL ON FUNCTION public.reading_delete_plan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_delete_plan(uuid) TO service_role;

-- Deletes a PREVIEW edition. The tombstone is inserted before the row is deleted, in the same transaction.
CREATE OR REPLACE FUNCTION public.reading_admin_delete_preview_edition(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; ids uuid[]; t public.reading_storage_cleanup; plan jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  plan := public.reading_delete_plan(p_edition_id);
  IF plan ? 'cleanupId' THEN RETURN plan; END IF;
  SELECT coalesce(array_agg(value::uuid), '{}') INTO ids FROM jsonb_array_elements_text(plan->'versionIds');
  INSERT INTO public.reading_storage_cleanup (edition_id, edition_key, version_ids) VALUES (e.id, e.edition_key, ids) RETURNING * INTO t;
  DELETE FROM public.reading_editions WHERE id = e.id;
  RETURN jsonb_build_object('editionKey', e.edition_key, 'cleanupId', t.id, 'versionIds', to_jsonb(ids));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_get(p_cleanup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c public.reading_storage_cleanup;
BEGIN
  SELECT * INTO c FROM public.reading_storage_cleanup WHERE id = p_cleanup_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cleanup record not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('cleanupId', c.id, 'editionId', c.edition_id, 'editionKey', c.edition_key, 'versionIds', to_jsonb(c.version_ids), 'state', c.state, 'attempts', c.attempts);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_done(p_cleanup_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.reading_storage_cleanup SET state = 'done', completed_at = now(), last_error = NULL WHERE id = p_cleanup_id AND state = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Cleanup record not pending' USING errcode = '55006'; END IF;
  RETURN jsonb_build_object('cleanupId', p_cleanup_id, 'state', 'done');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_failed(p_cleanup_id uuid, p_error text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.reading_storage_cleanup SET attempts = attempts + 1, last_error = left(p_error, 500) WHERE id = p_cleanup_id AND state = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Cleanup record not pending' USING errcode = '55006'; END IF;
  RETURN jsonb_build_object('cleanupId', p_cleanup_id, 'state', 'pending');
END
$$;

REVOKE ALL ON FUNCTION public.reading_admin_publish_manifest(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_publish_begin(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_publish_record(uuid, text, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_publish_mark_public(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_publish_revert(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_admin_delete_preview_edition(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_storage_cleanup_get(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_storage_cleanup_done(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_storage_cleanup_failed(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_admin_publish_manifest(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_publish_begin(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_publish_record(uuid, text, text, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_publish_mark_public(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_publish_revert(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_delete_preview_edition(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_storage_cleanup_get(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_storage_cleanup_done(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_storage_cleanup_failed(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.reading_publish_inventory(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_publish_inventory(uuid, uuid) TO service_role;

COMMIT;
