-- Stage 142 assertions (run after stage141 assertions + STAGE142 on the same throwaway database). Never production.

DO $$
DECLARE ed uuid; ver text; vid uuid; l jsonb; n_pub int;
BEGIN
  SELECT id, (SELECT v.version FROM public.reading_versions v WHERE v.id = e.published_version_id), published_version_id INTO ed, ver, vid FROM public.reading_editions e WHERE edition_key = 'bk-1';
  IF (SELECT status FROM public.reading_editions WHERE id = ed) <> 'published' THEN RAISE EXCEPTION 'precondition: bk-1 published'; END IF;

  SELECT count(*) INTO n_pub FROM public.reading_editions WHERE status = 'published';
  -- 1. The migration is fail-safe: every pre-existing edition is now audience preview, so the ordinary anonymous reads show nothing.
  IF (SELECT count(*) FROM public.reading_editions WHERE audience <> 'preview') <> 0 THEN RAISE EXCEPTION 'existing editions must default to preview'; END IF;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_editions() <> '[]'::jsonb THEN RAISE EXCEPTION 'public catalog must exclude preview editions: %', public.reading_public_editions(); END IF;
  IF public.reading_public_edition('bk-1') IS NOT NULL THEN RAISE EXCEPTION 'public manifest served a preview edition'; END IF;
  IF public.reading_public_asset('bk-1', ver, 'p1', 'fit') IS NOT NULL OR public.reading_public_asset('bk-1', ver, 'p1', 'zoom') IS NOT NULL THEN RAISE EXCEPTION 'public asset served a preview edition'; END IF;
  RESET ROLE;

  -- 2. The preview path needs the key. Wrong, short, null and deactivated keys get nothing.
  INSERT INTO public.reading_preview_keys (label, key_sha256) VALUES ('t', encode(sha256(convert_to('preview-key-0123456789abcdef0123456789abcdef','UTF8')),'hex'));
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_preview_editions(NULL) <> '[]'::jsonb OR public.reading_preview_editions('short') <> '[]'::jsonb OR public.reading_preview_editions('wrong-key-0123456789abcdef0123456789abcdef') <> '[]'::jsonb THEN RAISE EXCEPTION 'preview list served without the key'; END IF;
  IF public.reading_preview_edition('wrong-key-0123456789abcdef0123456789abcdef', 'bk-1') IS NOT NULL THEN RAISE EXCEPTION 'preview manifest served without the key'; END IF;
  IF public.reading_preview_asset('wrong-key-0123456789abcdef0123456789abcdef', 'bk-1', ver, 'p1', 'fit') IS NOT NULL THEN RAISE EXCEPTION 'preview asset served without the key'; END IF;
  l := public.reading_preview_editions('preview-key-0123456789abcdef0123456789abcdef');
  IF l::text NOT LIKE '%"editionId": "bk-1"%' OR jsonb_array_length(l) <> n_pub THEN RAISE EXCEPTION 'preview list with key wrong: %', l; END IF;
  IF public.reading_preview_edition('preview-key-0123456789abcdef0123456789abcdef', 'bk-1') IS NULL THEN RAISE EXCEPTION 'preview manifest with key missing'; END IF;
  IF public.reading_preview_asset('preview-key-0123456789abcdef0123456789abcdef', 'bk-1', ver, 'p1', 'fit') IS NULL THEN RAISE EXCEPTION 'preview asset with key missing'; END IF;
  PERFORM public.t_expect_fail('SELECT count(*) FROM public.reading_preview_keys', 'permission denied');
  RESET ROLE;
  UPDATE public.reading_preview_keys SET active = false;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_preview_editions('preview-key-0123456789abcdef0123456789abcdef') <> '[]'::jsonb THEN RAISE EXCEPTION 'deactivated key still works'; END IF;
  RESET ROLE;
  UPDATE public.reading_preview_keys SET active = true;

  -- 3. Only an AAL2 admin sets the audience, and never while published.
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''public'')', ed), 'permission denied');
  RESET ROLE;
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''public'')', ed), 'Admin permission required');
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''public'')', ed), 'AAL2 required');
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''public'')', ed), 'Hide the edition');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''everyone'')', ed), 'Unknown audience');
  IF public.reading_admin_get(ed)->'edition'->>'audience' <> 'preview' THEN RAISE EXCEPTION 'admin view must show the audience'; END IF;
  PERFORM public.reading_admin_hide(ed);
  PERFORM public.reading_admin_set_audience(ed, 'public');
  PERFORM public.reading_admin_publish(ed, vid);
  RESET ROLE;

  -- 4. Public now: ordinary reads serve it; the key-gated preview path no longer lists it.
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF jsonb_array_length(public.reading_public_editions()) <> 1 OR public.reading_public_edition('bk-1') IS NULL OR public.reading_public_asset('bk-1', ver, 'p1', 'fit') IS NULL THEN RAISE EXCEPTION 'public edition not served'; END IF;
  IF public.reading_preview_editions('preview-key-0123456789abcdef0123456789abcdef')::text LIKE '%"bk-1"%' OR public.reading_preview_edition('preview-key-0123456789abcdef0123456789abcdef', 'bk-1') IS NOT NULL OR public.reading_preview_asset('preview-key-0123456789abcdef0123456789abcdef', 'bk-1', ver, 'p1', 'fit') IS NOT NULL THEN RAISE EXCEPTION 'preview path must not serve a public edition'; END IF;
  RESET ROLE;

  -- 5. Back to preview: hide first, flip, publish; the public catalog empties again.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_audience(%L, ''preview'')', ed), 'Hide the edition');
  PERFORM public.reading_admin_hide(ed);
  PERFORM public.reading_admin_set_audience(ed, 'preview');
  PERFORM public.reading_admin_publish(ed, vid);
  RESET ROLE;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_editions() <> '[]'::jsonb OR public.reading_public_asset('bk-1', ver, 'p1', 'fit') IS NOT NULL THEN RAISE EXCEPTION 'edition back in preview is still public'; END IF;
  RESET ROLE;

  -- 6. A newly created edition is preview by default.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  IF public.reading_admin_create_digital('Fresh', NULL, NULL)->'edition'->>'audience' <> 'preview' THEN RAISE EXCEPTION 'new edition must default to preview'; END IF;
  RESET ROLE;
  RAISE NOTICE 'PASS stage 142: preview editions are excluded from every anonymous public read; the key-gated path and AAL2 audience control work';
END $$;
SELECT 'STAGE142 assertions complete' AS result;
