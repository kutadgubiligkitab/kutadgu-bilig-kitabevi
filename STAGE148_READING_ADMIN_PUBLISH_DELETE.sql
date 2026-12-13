-- Stage 148: admin publish and delete for free-reading editions (review round 2). ADDITIVE on top of Stages 141-147.
-- MANUAL REVIEW/APPLY ONLY. The code change that adds this file does NOT apply it. Touches only reading_* objects.
-- Apply in ONE transaction (this file is BEGIN ... COMMIT). Test on a Supabase test branch first; never on the shared database without owner approval.
--
-- Access model:
--  * Every function below is EXECUTE-able by service_role ONLY. authenticated and anon are revoked.
--  * The Worker first checks the caller is an admin with AAL2, using the caller's own token (reading_admin_get runs the
--    existing admin check), and only then calls these functions with the server-side service key. The service key is never
--    sent to the browser and never logged.
--  * Because service_role has no JWT, these functions do not repeat the admin check; the grants are the control.
--
-- Protection of dg-e52331f985 (any SQL path, including the Stage 141 hide and show functions):
--  * Trigger on reading_editions: refuses DELETE, and refuses an UPDATE that changes any field that decides what /api/reading/* serves
--    (audience, status, published_version_id, previous_version_id, kind, book_id, title, author, cover_url, edition_key).
--  * Trigger on reading_versions and reading_pages: refuses changes to the protected edition's versions and pages that change what is
--    served (status, page_count, version, the published version's pages, and deletes).
--
-- Publish state:
--  * reading_publish_jobs: one open job per (edition, version). Stores the verified inventory (key, size, sha256 of every file).
--  * reading_edition_leases: one exclusive lease per edition. Publish, revert and delete take it; a second run is refused (55P03).
--    Every job step must present the lease token, so rollback and deletion cannot race a publish.
--  * Public is reached only by reading_publish_mark_public, which needs a verified job for the published version and a valid lease.
--
-- Delete:
--  * reading_storage_cleanup: one tombstone per edition (unique edition_id). Written in the same transaction as the row delete.
--    A repeated delete of the same edition returns the existing tombstone.
--
-- Rollback: STAGE148_READING_ADMIN_PUBLISH_DELETE_ROLLBACK.sql. It refuses while pending tombstones or live leases exist, and it does
-- NOT restore data that a delete already removed.

BEGIN;

CREATE TABLE IF NOT EXISTS public.reading_publish_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.reading_versions(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('copying', 'verified', 'public', 'rolled_back', 'cleanup_pending', 'done', 'failed')),
  -- Verified inventory: [{"key": text, "size": int, "sha256": hex}] for every expected file. Set when the job becomes verified.
  inventory jsonb,
  detail text,
  files integer CHECK (files IS NULL OR files >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS reading_publish_jobs_open_idx ON public.reading_publish_jobs (edition_id, version_id)
  WHERE state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed');
ALTER TABLE public.reading_publish_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_publish_jobs FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.reading_edition_leases (
  edition_id uuid PRIMARY KEY REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  token uuid NOT NULL,
  until timestamptz NOT NULL
);
ALTER TABLE public.reading_edition_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_edition_leases FROM PUBLIC, anon, authenticated;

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
REVOKE ALL ON public.reading_storage_cleanup FROM PUBLIC, anon, authenticated;

-- ---------- protection of dg-e52331f985 ----------

CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.edition_key = 'dg-e52331f985' AND (
       NEW.audience IS DISTINCT FROM OLD.audience OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.published_version_id IS DISTINCT FROM OLD.published_version_id OR NEW.previous_version_id IS DISTINCT FROM OLD.previous_version_id
    OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.book_id IS DISTINCT FROM OLD.book_id OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.author IS DISTINCT FROM OLD.author OR NEW.cover_url IS DISTINCT FROM OLD.cover_url OR NEW.edition_key IS DISTINCT FROM OLD.edition_key
  ) THEN
    RAISE EXCEPTION 'Protected public edition cannot be changed' USING errcode = '42501';
  END IF;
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

CREATE OR REPLACE FUNCTION public._reading_protect_versions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE k_old text; k_new text;
BEGIN
  SELECT e.edition_key INTO k_old FROM public.reading_editions e WHERE e.id = OLD.edition_id;
  IF TG_OP = 'DELETE' THEN
    IF k_old = 'dg-e52331f985' THEN RAISE EXCEPTION 'Versions of the protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  SELECT e.edition_key INTO k_new FROM public.reading_editions e WHERE e.id = NEW.edition_id;
  -- Checks both the old and the new parent: a version cannot be moved away from, or into, the protected edition.
  IF k_old IS DISTINCT FROM 'dg-e52331f985' AND k_new IS DISTINCT FROM 'dg-e52331f985' THEN RETURN NEW; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.page_count IS DISTINCT FROM OLD.page_count OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.seq IS DISTINCT FROM OLD.seq OR NEW.edition_id IS DISTINCT FROM OLD.edition_id THEN
    RAISE EXCEPTION 'Versions of the protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_versions() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS reading_versions_protect ON public.reading_versions;
CREATE TRIGGER reading_versions_protect BEFORE UPDATE OR DELETE ON public.reading_versions
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_versions();

CREATE OR REPLACE FUNCTION public._reading_protect_pages()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE vids uuid[]; hit boolean;
BEGIN
  -- Both the old and the new version are checked, so a page cannot be moved off the protected published version either.
  IF TG_OP = 'INSERT' THEN vids := ARRAY[NEW.version_id];
  ELSIF TG_OP = 'DELETE' THEN vids := ARRAY[OLD.version_id];
  ELSE vids := ARRAY[OLD.version_id, NEW.version_id];
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.reading_editions e
    WHERE e.edition_key = 'dg-e52331f985' AND e.published_version_id = ANY (vids)
  ) INTO hit;
  IF hit THEN RAISE EXCEPTION 'Pages of the published protected public edition cannot be changed' USING errcode = '42501'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_pages() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS reading_pages_protect ON public.reading_pages;
CREATE TRIGGER reading_pages_protect BEFORE INSERT OR UPDATE OR DELETE ON public.reading_pages
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_pages();

-- ---------- leases ----------

-- Takes the edition's exclusive lease. Caller must hold the edition row lock (SELECT ... FOR UPDATE).
CREATE OR REPLACE FUNCTION public._reading_lease_take(p_edition_id uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE l public.reading_edition_leases; t uuid := gen_random_uuid();
BEGIN
  SELECT * INTO l FROM public.reading_edition_leases WHERE edition_id = p_edition_id FOR UPDATE;
  IF FOUND AND l.until > now() THEN RAISE EXCEPTION 'Another publish or delete is running for this edition' USING errcode = '55P03'; END IF;
  INSERT INTO public.reading_edition_leases (edition_id, token, until) VALUES (p_edition_id, t, now() + interval '15 minutes')
    ON CONFLICT (edition_id) DO UPDATE SET token = EXCLUDED.token, until = EXCLUDED.until;
  RETURN t;
END
$$;

CREATE OR REPLACE FUNCTION public._reading_lease_check(p_edition_id uuid, p_token uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE edition_id = p_edition_id AND token = p_token AND until > now()) THEN
    RAISE EXCEPTION 'Publish lease is not held' USING errcode = '55P03';
  END IF;
END
$$;

-- ---------- publish ----------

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

-- Read-only: the edition, its open job (if any), and whether a lease is live. Used by the dry run and by the live run.
CREATE OR REPLACE FUNCTION public.reading_publish_state(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; j public.reading_publish_jobs; live boolean; job_json jsonb := NULL;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO j FROM public.reading_publish_jobs
    WHERE edition_id = e.id AND state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed')
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    job_json := jsonb_build_object('jobId', j.id, 'state', j.state, 'versionId', j.version_id, 'inventory', j.inventory);
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE edition_id = e.id AND until > now()) INTO live;
  RETURN jsonb_build_object(
    'edition', jsonb_build_object('id', e.id, 'editionKey', e.edition_key, 'audience', e.audience, 'status', e.status,
                                  'publishedVersionId', e.published_version_id),
    'job', job_json,
    'versionIds', (SELECT coalesce(jsonb_agg(v.id ORDER BY v.seq), '[]'::jsonb) FROM public.reading_versions v WHERE v.edition_id = e.id),
    'leaseActive', live);
END
$$;

-- Starts or resumes the publish job for the published version and takes the edition lease.
CREATE OR REPLACE FUNCTION public.reading_publish_begin(p_edition_id uuid, p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; j public.reading_publish_jobs; t uuid;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.status <> 'published' THEN RAISE EXCEPTION 'Publish the edition before making it public' USING errcode = '55006'; END IF;
  IF e.published_version_id IS DISTINCT FROM p_expected_version_id THEN RAISE EXCEPTION 'The published version changed' USING errcode = '55006'; END IF;
  t := public._reading_lease_take(e.id);
  SELECT * INTO j FROM public.reading_publish_jobs
    WHERE edition_id = e.id AND version_id = p_expected_version_id AND state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.reading_publish_jobs (edition_id, version_id, state)
      VALUES (e.id, p_expected_version_id, CASE WHEN e.audience = 'public' THEN 'public' ELSE 'copying' END)
      RETURNING * INTO j;
  ELSIF j.state = 'failed' THEN
    UPDATE public.reading_publish_jobs SET state = 'copying', detail = NULL, updated_at = now() WHERE id = j.id RETURNING * INTO j;
  END IF;
  RETURN jsonb_build_object('jobId', j.id, 'state', j.state, 'inventory', j.inventory, 'leaseToken', t,
                            'editionKey', e.edition_key, 'audience', e.audience, 'versionId', e.published_version_id);
END
$$;

-- Records a step. Moves: copying -> verified (stores the inventory) | failed; public -> cleanup_pending | done; cleanup_pending -> cleanup_pending | done.
CREATE OR REPLACE FUNCTION public.reading_publish_record(p_job_id uuid, p_lease uuid, p_state text, p_detail text, p_files integer, p_inventory jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; e public.reading_editions;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  PERFORM public._reading_lease_check(j.edition_id, p_lease);
  SELECT * INTO e FROM public.reading_editions WHERE id = j.edition_id;
  IF e.status <> 'published' OR e.published_version_id IS DISTINCT FROM j.version_id THEN
    RAISE EXCEPTION 'The published version changed; this job is stale' USING errcode = '55006';
  END IF;
  IF NOT (
       (p_state = 'verified' AND j.state = 'copying' AND p_inventory IS NOT NULL AND jsonb_typeof(p_inventory) = 'array')
    OR (p_state = 'failed' AND j.state IN ('copying', 'verified'))
    OR (p_state = 'cleanup_pending' AND j.state IN ('public', 'cleanup_pending'))
    OR (p_state = 'done' AND j.state IN ('public', 'cleanup_pending'))
  ) THEN RAISE EXCEPTION 'Publish job state cannot move from % to %', j.state, p_state USING errcode = '55006'; END IF;
  UPDATE public.reading_publish_jobs
    SET state = p_state, detail = left(p_detail, 500), files = coalesce(p_files, files),
        inventory = CASE WHEN p_state = 'verified' THEN p_inventory ELSE inventory END, updated_at = now()
    WHERE id = j.id;
  RETURN jsonb_build_object('jobId', j.id, 'state', p_state);
END
$$;

-- The only route to public. Needs a verified (or already public) job for the published version and the lease.
CREATE OR REPLACE FUNCTION public.reading_publish_mark_public(p_job_id uuid, p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; e public.reading_editions;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  PERFORM public._reading_lease_check(j.edition_id, p_lease);
  IF j.state NOT IN ('verified', 'public', 'cleanup_pending') OR j.inventory IS NULL THEN
    RAISE EXCEPTION 'Verify the copy before making the edition public' USING errcode = '55006';
  END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = j.edition_id FOR UPDATE;
  IF e.status <> 'published' OR e.published_version_id IS DISTINCT FROM j.version_id THEN
    RAISE EXCEPTION 'The published version changed' USING errcode = '55006';
  END IF;
  IF e.audience <> 'public' THEN
    PERFORM set_config('kutadgu.publish_job', j.id::text, true);
    UPDATE public.reading_editions SET audience = 'public', updated_at = now() WHERE id = e.id;
    PERFORM public._reading_event(e.id, j.version_id, 'audience_changed', jsonb_build_object('audience', 'public', 'publishJob', j.id));
  END IF;
  UPDATE public.reading_publish_jobs SET state = CASE WHEN state = 'verified' THEN 'public' ELSE state END, updated_at = now() WHERE id = j.id;
  RETURN jsonb_build_object('jobId', j.id, 'audience', 'public', 'editionKey', e.edition_key);
END
$$;

-- Puts a public edition back to preview after its public check failed. Never for the protected edition.
CREATE OR REPLACE FUNCTION public.reading_publish_revert(p_job_id uuid, p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs; e public.reading_editions;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  PERFORM public._reading_lease_check(j.edition_id, p_lease);
  IF j.state <> 'public' THEN RAISE EXCEPTION 'Only a public job can be reverted' USING errcode = '55006'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = j.edition_id FOR UPDATE;
  IF e.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be reverted' USING errcode = '42501'; END IF;
  IF e.status <> 'published' OR e.published_version_id IS DISTINCT FROM j.version_id THEN
    RAISE EXCEPTION 'The published version changed; this job is stale' USING errcode = '55006';
  END IF;
  UPDATE public.reading_editions SET audience = 'preview', updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, j.version_id, 'audience_changed', jsonb_build_object('audience', 'preview', 'publishJob', j.id, 'reason', 'public_verify_failed'));
  UPDATE public.reading_publish_jobs SET state = 'rolled_back', detail = 'public verification failed', updated_at = now() WHERE id = j.id;
  RETURN jsonb_build_object('jobId', j.id, 'audience', 'preview', 'editionKey', e.edition_key);
END
$$;

-- Renews the lease before every R2 write or delete. Refuses (55P03) if the lease expired or the token changed; refuses (55006)
-- if the job's version is no longer the published one. The Worker stops its storage work on any refusal.
CREATE OR REPLACE FUNCTION public.reading_publish_heartbeat(p_job_id uuid, p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE until_at timestamptz;
BEGIN
  -- One conditional statement: renews only if the lease is still this token, not expired, and the job's version is still the
  -- published one. No separate check-then-update, so a run that lost the lease cannot renew it.
  UPDATE public.reading_edition_leases l SET until = now() + interval '15 minutes'
    FROM public.reading_publish_jobs j, public.reading_editions e
    WHERE j.id = p_job_id AND l.edition_id = j.edition_id AND l.token = p_lease AND l.until > now()
      AND e.id = j.edition_id AND e.status = 'published' AND e.published_version_id = j.version_id
    RETURNING l.until INTO until_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publish lease lost, or the published version changed' USING errcode = '55P03';
  END IF;
  RETURN jsonb_build_object('jobId', p_job_id, 'until', until_at);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_publish_release(p_job_id uuid, p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_publish_jobs;
BEGIN
  SELECT * INTO j FROM public.reading_publish_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish job not found' USING errcode = 'P0002'; END IF;
  DELETE FROM public.reading_edition_leases WHERE edition_id = j.edition_id AND token = p_lease;
  RETURN jsonb_build_object('released', true);
END
$$;

-- ---------- delete (idempotent by edition) ----------

CREATE OR REPLACE FUNCTION public.reading_admin_delete_preview_edition(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; ids uuid[]; c public.reading_storage_cleanup; t uuid;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO c FROM public.reading_storage_cleanup WHERE edition_id = p_edition_id;
    IF FOUND THEN
      RETURN jsonb_build_object('editionKey', c.edition_key, 'cleanupId', c.id, 'versionIds', to_jsonb(c.version_ids), 'repeat', true);
    END IF;
    RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002';
  END IF;
  IF e.edition_key = 'dg-e52331f985' OR e.audience <> 'preview' THEN
    RAISE EXCEPTION 'Only a preview edition can be deleted' USING errcode = '55006';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE edition_id = e.id AND until > now()) THEN
    RAISE EXCEPTION 'Another publish or delete is running for this edition' USING errcode = '55P03';
  END IF;
  SELECT coalesce(array_agg(v.id), '{}') INTO ids FROM public.reading_versions v WHERE v.edition_id = e.id;
  INSERT INTO public.reading_storage_cleanup (edition_id, edition_key, version_ids) VALUES (e.id, e.edition_key, ids) RETURNING id INTO t;
  DELETE FROM public.reading_editions WHERE id = e.id;
  RETURN jsonb_build_object('editionKey', e.edition_key, 'cleanupId', t, 'versionIds', to_jsonb(ids), 'repeat', false);
END
$$;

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

-- ---------- grants: service_role only ----------

-- Internal helpers: called only from the definer functions above. Never executable by a browser role.
REVOKE EXECUTE ON FUNCTION public._reading_lease_take(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._reading_lease_check(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._reading_protect_editions() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._reading_protect_versions() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._reading_protect_pages() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.reading_admin_publish_manifest(uuid)', 'public.reading_publish_state(uuid)',
    'public.reading_publish_begin(uuid, uuid)', 'public.reading_publish_record(uuid, uuid, text, text, integer, jsonb)',
    'public.reading_publish_mark_public(uuid, uuid)', 'public.reading_publish_revert(uuid, uuid)', 'public.reading_publish_release(uuid, uuid)', 'public.reading_publish_heartbeat(uuid, uuid)',
    'public.reading_admin_delete_preview_edition(uuid)', 'public.reading_storage_cleanup_get(uuid)',
    'public.reading_storage_cleanup_done(uuid)', 'public.reading_storage_cleanup_failed(uuid, text)'
  ] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO service_role';
  END LOOP;
END
$$;

COMMIT;
