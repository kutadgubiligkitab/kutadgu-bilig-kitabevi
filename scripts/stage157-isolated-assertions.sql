-- Stage 157 assertions (run after stage156-isolated-assertions.sql, whose helpers it uses). Never production.
DO $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; vid uuid; up uuid; s jsonb; p jsonb;
  f1 text := 's1-10-' || repeat('a', 64); f2 text := 's1-10-' || repeat('b', 64);
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title) VALUES (ed, 'dg-t157', 'digital', 'T157');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880);
  vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, NULL, NULL)', vid, 'nonsense'), 'Invalid file identity');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, NULL, NULL)', vid, 's1-11-' || repeat('a', 64)), 'Invalid file identity');
  PERFORM public.reading_admin_bind_upload(vid, f1, ARRAY[3,2,3], 1);
  PERFORM public.reading_admin_bind_upload(vid, f1, ARRAY[2,3], 1);      -- the same file and choice again: fine
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2,3], 1)', vid, f2), 'different file');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2], 1)', vid, f1), 'page choice');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_bind_upload(%L, %L, ARRAY[2,3], NULL)', vid, f1), 'page choice');
  s := public.reading_admin_upload_state(up);
  PERFORM public.t_check(s->>'fileId' = f1 AND s->'excludePages' = '[2,3]'::jsonb AND s->>'coverPage' = '1', 'upload state does not carry the identity and choice');
  PERFORM public.reading_admin_record_part(up, 1, 'e', 10);
  PERFORM public.reading_admin_complete_upload(up, 10);
  s := public.reading_admin_complete_upload(up, 10);                      -- the first reply was lost
  PERFORM public.t_check((s->>'repeated')::boolean AND s->>'status' = 'queued', 'completing twice is not safe');
  RESET ROLE;
  PERFORM public.t_check((SELECT count(*) FROM public.reading_jobs WHERE version_id = vid) = 1, 'a repeated completion queued a second job');
  p := public._reading_progress_json(ed);
  PERFORM public.t_check(p#>>'{version,fileId}' = f1 AND p#>'{version,excludePages}' = '[2,3]'::jsonb, 'progress does not carry the identity');
  RAISE NOTICE 'PASS stage 157 bound uploads and repeatable completion';
END $$;
DO $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; up uuid; a jsonb;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title) VALUES (ed, 'dg-t157b', 'digital', 'T157b');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880); up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_abort_upload(up);
  a := public.reading_admin_abort_upload(up);
  PERFORM public.t_check(a ? 'sourceKey', 'aborting twice is not safe');
  RAISE NOTICE 'PASS stage 157 repeatable abort';
END $$;
