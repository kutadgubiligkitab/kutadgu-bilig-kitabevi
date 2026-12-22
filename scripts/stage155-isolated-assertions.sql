-- Stage 155 assertions (after 141-145 on the same throwaway database). Never production.
DO $$
DECLARE ed uuid := gen_random_uuid(); vid uuid := gen_random_uuid(); jid uuid := gen_random_uuid(); p jsonb;
  tok text := 'runner-token-0123456789abcdef0123456789abcdef';
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title) VALUES (ed, 'dg-t155', 'digital', 'T155');
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, ed, 1, 'v1', 'preparing', 'reading-source/t155/a', 10);
  INSERT INTO public.reading_jobs (id, version_id, attempt, status) VALUES (jid, vid, 1, 'running');

  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_progress(%L, %L, 1, 2)', 'wrong-token-wrong-token-wrong-token-1234', jid), 'not authorised');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_progress(%L, %L, 3, 2)', tok, jid), 'Invalid progress');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_job_progress(%L)', ed), 'denied');
  PERFORM public.reading_runner_progress(tok, jid, 25, 100);
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_job_progress(%L)', ed), 'Admin');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  p := public.reading_admin_job_progress(ed);
  IF p IS DISTINCT FROM '{"status":"running","done":25,"total":100}'::jsonb THEN RAISE EXCEPTION 'STAGE155 FAIL %', p; END IF;
  RESET ROLE;
  DELETE FROM public.reading_versions WHERE id = vid;
  DELETE FROM public.reading_editions WHERE id = ed;
  RAISE NOTICE 'PASS stage 155 page progress';
END $$;
