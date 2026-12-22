-- Stage 159 assertions (run after the stage 156 and 157 assertions, whose helpers it uses). Never production.
\set TOKEN 'runner-token-0123456789abcdef0123456789abcdef'
CREATE FUNCTION public.t_upload(p_key text, p_storage text, p_own boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; vid uuid; up uuid;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, cover_url) VALUES (ed, p_key, 'digital', 'T', 'https://example.test/cover.jpg');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880);
  vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_bind_upload(vid, 's1-10-' || repeat('c', 64), NULL, 1, p_own);
  IF p_storage IS NOT NULL THEN PERFORM public.reading_admin_mark_storage(up, p_storage); END IF;
  PERFORM public.reading_admin_record_part(up, 1, 'e', 10);
  PERFORM public.reading_admin_complete_upload(up, 10);
  RESET ROLE;
  RETURN vid;
END $$;

-- 1. each runner claims only its own storage
SELECT public.t_check(public._reading_storage_match(NULL, 'preview') = false AND public._reading_storage_match(NULL, 'production') = false
  AND public._reading_storage_match(NULL, NULL) AND public._reading_storage_match('preview', NULL), 'an unlabelled upload is not production');
SELECT public.t_upload('dg-t159p', 'production') AS vp \gset
SELECT public.t_upload('dg-t159q', 'preview') AS vq \gset
UPDATE public.reading_jobs SET status = 'succeeded' WHERE status IN ('queued', 'running') AND version_id NOT IN (:'vp', :'vq');
SELECT public.t_check(public.reading_runner_pending(:'TOKEN', 'production') = 1 AND public.reading_runner_pending(:'TOKEN', 'preview') = 1
  AND public.reading_runner_pending(:'TOKEN') = 1, 'pending counts are not per storage');
SELECT public.t_check(public.reading_runner_claim(:'TOKEN', 'old-runner')->>'versionId' = :'vq', 'a runner that names no storage claimed a production job');
SELECT public.t_check(public.reading_runner_claim(:'TOKEN', 'old-runner') IS NULL, 'a runner that names no storage claimed a second job');
SELECT public.t_check(public.reading_runner_claim(:'TOKEN', 'preview', 'preview') IS NULL, 'preview claimed production');
SELECT public.t_check(public.reading_runner_claim(:'TOKEN', 'prod', 'production')->>'versionId' = :'vp', 'production could not claim its job');
DO $$
DECLARE up uuid;
BEGIN
  SELECT u.id INTO up FROM public.reading_uploads u JOIN public.reading_versions v ON v.id = u.version_id JOIN public.reading_editions e ON e.id = v.edition_id WHERE e.edition_key = 'dg-t159p';
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_mark_storage(up, 'production');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_mark_storage(%L, %L)', up, 'preview'), 'different storage');
  RESET ROLE;
  RAISE NOTICE 'PASS stage 159 jobs belong to one storage';
END $$;

-- 2. a manual retry gets three automatic attempts again
CREATE FUNCTION public.t_fail(p_vid uuid, p_retryable boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE jid uuid;
BEGIN
  SELECT id INTO jid FROM public.reading_jobs WHERE version_id = p_vid AND status = 'running';
  IF jid IS NULL THEN
    UPDATE public.reading_jobs SET status = 'running' WHERE version_id = p_vid AND status = 'queued' RETURNING id INTO jid;
  END IF;
  PERFORM public.reading_runner_fail('runner-token-0123456789abcdef0123456789abcdef', jid, 'boom', p_retryable);
  RETURN (SELECT status FROM public.reading_versions WHERE id = p_vid);
END $$;
SELECT public.t_check(public.t_fail(:'vp', true) = 'queued', 'attempt 1');
SELECT public.t_check(public.t_fail(:'vp', true) = 'queued', 'attempt 2');
SELECT public.t_check(public.t_fail(:'vp', true) = 'failed', 'attempt 3 ends the automatic tries');
SELECT public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
BEGIN;
SELECT public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
SELECT public.reading_admin_retry_preparation(:'vp');
COMMIT;
SELECT public.t_check(public.t_fail(:'vp', true) = 'queued', 'after a manual retry, attempt 1');
SELECT public.t_check(public.t_fail(:'vp', true) = 'queued', 'after a manual retry, attempt 2');
SELECT public.t_check(public.t_fail(:'vp', true) = 'failed', 'after a manual retry, attempt 3 ends them');
DO $$ BEGIN RAISE NOTICE 'PASS stage 159 a manual retry gets a full set of attempts'; END $$;

-- 3. the progress data says whether the failure is permanent and whether the PDF is kept
BEGIN;
SELECT public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
SELECT public.reading_admin_retry_preparation(:'vp');
COMMIT;
SELECT public.t_check(public.t_fail(:'vp', false) = 'failed', 'a permanent failure ends at once');
SELECT public.t_check(p#>>'{version,retryable}' = 'false' AND p#>>'{version,sourceKept}' = 'true', 'progress: permanent failure')
  FROM (SELECT public._reading_progress_json(edition_id) AS p FROM public.reading_versions WHERE id = :'vp') x;
DO $$ BEGIN RAISE NOTICE 'PASS stage 159 permanent failures are marked'; END $$;

-- 4. the chosen page wins over a cover link only when asked, and only for the published version; source deletion is recorded
SELECT public.t_upload('dg-t159c', 'production', true) AS vc \gset
SELECT public.t_upload('dg-t159d', 'production', false) AS vd \gset
CREATE FUNCTION public.t_finish(p_vid uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE jid uuid;
BEGIN
  UPDATE public.reading_jobs SET status = 'running' WHERE version_id = p_vid AND status = 'queued';
  UPDATE public.reading_versions SET status = 'preparing' WHERE id = p_vid;
  SELECT id INTO jid FROM public.reading_jobs WHERE version_id = p_vid AND status = 'running';
  PERFORM public.t_complete(p_vid);
  PERFORM public._reading_publish_core(edition_id, p_vid) FROM public.reading_versions WHERE id = p_vid;
  RETURN jid;
END $$;
SELECT public.t_finish(:'vc') AS jc \gset
SELECT public.t_finish(:'vd') AS jd \gset
SELECT public.t_check(public._reading_meta(e)->>'cover' LIKE '/api/reading/asset/dg-t159c/%/cover/cover.webp', 'own page cover did not win') FROM public.reading_editions e WHERE edition_key = 'dg-t159c';
SELECT public.t_check(public._reading_meta(e)->>'cover' = 'https://example.test/cover.jpg', 'the cover link no longer wins by default') FROM public.reading_editions e WHERE edition_key = 'dg-t159d';
SELECT public.reading_runner_source_deleted(:'TOKEN', :'jc');
SELECT public.reading_runner_source_deleted(:'TOKEN', :'jc');
SELECT public.t_check(source_purged_at IS NOT NULL, 'source deletion not recorded') FROM public.reading_versions WHERE id = :'vc';
SELECT public.t_check((SELECT count(*) FROM public.reading_events WHERE version_id = :'vc' AND action = 'source_deleted') = 1, 'recorded more than once');
SELECT public.t_check(source_purged_at IS NULL, 'another version was touched') FROM public.reading_versions WHERE id = :'vd';
SELECT public.t_check(f->'keys' @> to_jsonb(ARRAY['reading-pages/' || :'vc' || '/p1.fit.webp', 'reading-pages/' || :'vc' || '/cover.webp']), 'file list')
  FROM (SELECT public.reading_admin_version_files(:'vc') AS f) x;
DO $$ BEGIN RAISE NOTICE 'PASS stage 159 cover choice, source deletion and file list'; END $$;

-- 5. who may call what
SELECT public.t_check(NOT has_function_privilege('anon', 'public.reading_admin_version_files(uuid)', 'execute')
  AND NOT has_function_privilege('authenticated', 'public.reading_admin_version_files(uuid)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_admin_mark_storage(uuid,text)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_admin_bind_upload(uuid,text,integer[],integer,boolean)', 'execute')
  AND has_function_privilege('anon', 'public.reading_runner_claim(text,text,text)', 'execute')
  AND NOT has_function_privilege('anon', 'public._reading_attempts_left(uuid)', 'execute'), 'privileges');
DO $$ BEGIN
  PERFORM public.t_expect_fail('SELECT public.reading_runner_claim(''wrong'', ''x'', ''production'')', 'Runner not authorised');
  RAISE NOTICE 'PASS stage 159 privileges';
END $$;
