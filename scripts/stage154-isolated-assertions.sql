-- Stage 154 assertions (after 141-145 on the same throwaway database). Never production.
DO $$
DECLARE ed uuid := gen_random_uuid(); vid uuid := gen_random_uuid(); p jsonb;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title) VALUES (ed, 'dg-t154', 'digital', 'T154');
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, ed, 1, 'v1', 'uploading', 'reading-source/t154/a', 10);

  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[1], NULL)', vid), 'denied');
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[1], NULL)', vid), 'Admin');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[1], NULL)', vid), 'AAL2');

  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[0], NULL)', vid), 'page list');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[5001], NULL)', vid), 'page list');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[2], 2)', vid), 'cover page');
  PERFORM public.t_expect_fail('SELECT public.reading_admin_set_prep_params(gen_random_uuid(), ARRAY[1], NULL)', 'not found');
  p := public.reading_admin_set_prep_params(vid, ARRAY[3,1,3,NULL], 2);
  IF (p->>'excluded')::int <> 2 THEN RAISE EXCEPTION 'STAGE154 FAIL count %', p; END IF;
  RESET ROLE;
  SELECT prep_params INTO p FROM public.reading_versions WHERE id = vid;
  IF p IS DISTINCT FROM '{"excludePages":[1,3],"coverPage":2}'::jsonb THEN RAISE EXCEPTION 'STAGE154 FAIL params %', p; END IF;
  -- an empty choice clears it
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_set_prep_params(vid, '{}', NULL);
  RESET ROLE;
  SELECT prep_params INTO p FROM public.reading_versions WHERE id = vid;
  IF p IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'STAGE154 FAIL clear %', p; END IF;
  UPDATE public.reading_versions SET status = 'queued' WHERE id = vid;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_prep_params(%L, ARRAY[1], NULL)', vid), 'only while');
  RESET ROLE;
  DELETE FROM public.reading_versions WHERE id = vid;
  DELETE FROM public.reading_editions WHERE id = ed;
  RAISE NOTICE 'PASS stage 154 page selection';
END $$;
