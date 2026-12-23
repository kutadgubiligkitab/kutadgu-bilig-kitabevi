-- Stage 167 assertions (run after the stage 156, 157, 159 and 166 assertions, whose helpers it uses). Never production.
UPDATE public.reading_jobs SET status = 'succeeded' WHERE status IN ('queued', 'running');

CREATE FUNCTION public.t_split(p_key text, p_split boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; vid uuid; up uuid; st jsonb; fid text := 's1-10-' || repeat('d', 64);
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, cover_url) VALUES (ed, p_key, 'digital', 'T', 'https://example.test/cover.jpg');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880);
  vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[2], 1, false, p_split);
  -- the same choice again is a resume; another split choice is refused
  PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[2], 1, false, p_split);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2], 1, false, %L)', vid, fid, NOT p_split), 'cannot change');
  st := public.reading_admin_upload_state(up);
  PERFORM public.reading_admin_mark_storage(up, 'production');
  PERFORM public.reading_admin_record_part(up, 1, 'e', 10);
  PERFORM public.reading_admin_complete_upload(up, 10);
  RESET ROLE;
  RETURN jsonb_build_object('editionId', ed, 'versionId', vid, 'state', st);
END $$;

SELECT public.t_split('dg-t167on', true) AS a \gset
SELECT public.t_split('dg-t167off', false) AS b \gset
SELECT public.t_check((:'a'::jsonb)#>>'{state,splitPages}' = 'true' AND (:'b'::jsonb)#>>'{state,splitPages}' = 'false', 'the upload remembers the choice');
SELECT public.t_check((SELECT prep_params->>'splitPages' FROM public.reading_versions WHERE id = ((:'a'::jsonb)->>'versionId')::uuid) = 'true', 'the runner is given it');
SELECT public.t_check((SELECT NOT prep_params ? 'splitPages' FROM public.reading_versions WHERE id = ((:'b'::jsonb)->>'versionId')::uuid), 'off leaves no key');
SELECT public.t_check(public._reading_progress_json(((:'a'::jsonb)->>'editionId')::uuid)#>>'{version,splitPages}' = 'true'
  AND public._reading_progress_json(((:'a'::jsonb)->>'editionId')::uuid)#>'{version,reviewPages}' = '[]'::jsonb, 'nothing to check yet');
UPDATE public.reading_versions SET prep_report = '{"split": {"cut": 4, "uncut": 2, "review": [3, 9]}}'::jsonb WHERE id = ((:'a'::jsonb)->>'versionId')::uuid;
SELECT public.t_check(public._reading_progress_json(((:'a'::jsonb)->>'editionId')::uuid)#>'{version,reviewPages}' = '[3, 9]'::jsonb, 'the list names the pages to check');
SELECT public.t_check(NOT has_function_privilege('anon', 'public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean)', 'EXECUTE'), 'same grants as before');
DO $$ BEGIN RAISE NOTICE 'PASS stage 167 split choice and pages to check'; END $$;
