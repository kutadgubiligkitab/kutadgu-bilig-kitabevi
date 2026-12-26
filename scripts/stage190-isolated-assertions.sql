-- Stage 190 assertions (run after the stage 156 to 188 assertions, whose helpers it uses). Never production.
UPDATE public.reading_jobs SET status = 'succeeded' WHERE status IN ('queued', 'running');

CREATE FUNCTION public.t_cover_only(p_key text, p_only boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; vid uuid; up uuid; st jsonb; fid text := 's1-10-' || repeat('e', 64);
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, cover_url) VALUES (ed, p_key, 'digital', 'T', 'https://example.test/cover.jpg');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880);
  vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2], NULL, false, false, true)', vid, fid), 'Invalid cover page');
  IF p_only THEN
    PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[2], 1, false, false, true);
  ELSE
    PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[2], 1, false, false);   -- the admin page from before: no such argument
  END IF;
  -- the same choice again is a resume; the other choice is refused
  PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[2], 1, false, false, p_only);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2], 1, false, false, %L)', vid, fid, NOT p_only), 'cannot change');
  st := public.reading_admin_upload_state(up);
  RESET ROLE;
  RETURN jsonb_build_object('editionId', ed, 'versionId', vid, 'state', st);
END $$;

SELECT public.t_cover_only('dg-t190on', true) AS a \gset
SELECT public.t_cover_only('dg-t190off', false) AS b \gset
SELECT public.t_check((:'a'::jsonb)#>>'{state,coverOnly}' = 'true' AND (:'b'::jsonb)#>>'{state,coverOnly}' = 'false', 'the upload remembers the choice');
SELECT public.t_check((SELECT prep_params->>'coverOnly' = 'true' AND prep_params->>'coverPage' = '1' FROM public.reading_versions WHERE id = ((:'a'::jsonb)->>'versionId')::uuid), 'the runner is given it');
SELECT public.t_check((SELECT NOT prep_params ? 'coverOnly' FROM public.reading_versions WHERE id = ((:'b'::jsonb)->>'versionId')::uuid), 'off leaves no key');
SELECT public.t_check(public._reading_progress_json(((:'a'::jsonb)->>'editionId')::uuid)#>>'{version,coverOnly}' = 'true'
  AND public._reading_progress_json(((:'b'::jsonb)->>'editionId')::uuid)#>>'{version,coverOnly}' = 'false', 'the list knows it');
SELECT public.t_check(public._reading_progress_json(((:'a'::jsonb)->>'editionId')::uuid) ? 'createdAt', 'the list keeps createdAt (newest first)');
SELECT public.t_check(count(*) = 1, 'one upload function') FROM pg_proc WHERE proname = 'reading_admin_bind_upload';
SELECT public.t_check(NOT has_function_privilege('anon', 'public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean, boolean)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean, boolean)', 'EXECUTE'), 'same grants as before');
DO $$ BEGIN RAISE NOTICE 'PASS stage 190 cover page only'; END $$;
