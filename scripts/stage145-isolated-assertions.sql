-- Stage 145 assertions (after 141-144 on the same throwaway database). Never production.
DO $$
DECLARE ed uuid := gen_random_uuid(); ed2 uuid := gen_random_uuid(); vid uuid := gen_random_uuid(); vid2 uuid := gen_random_uuid(); r jsonb; n int;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, author) VALUES (ed, 'dg-t145a', 'digital', 'T145 prepared', 'A'), (ed2, 'dg-t145b', 'digital', 'T145 unprepared', 'B');
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, page_count, source_page_count, verified_at, source_key, source_bytes)
    VALUES (vid, ed, 1, 'v1', 'prepared', 1, 1, now(), 'reading-source/t145/a', 10);
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint, fit_bytes)
    VALUES (vid, 'p1', 1, 1, 'reading-pages/' || vid || '/p1.fit.webp', 100, 100, '0000000000000001', 10);
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid2, ed2, 1, 'v1', 'uploaded', 'reading-source/t145/b', 10);

  -- 1. access
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_books()$q$, 'denied');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_show(gen_random_uuid(), true)$q$, 'denied');
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_books()$q$, 'Admin');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_show(gen_random_uuid(), true)$q$, 'Admin');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_books()$q$, 'AAL2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_show(gen_random_uuid(), true)$q$, 'AAL2');
  RESET ROLE;

  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  -- 2. list shows every edition, no private fields
  r := public.reading_admin_books();
  IF jsonb_array_length(r) < 2 THEN RAISE EXCEPTION 'list must contain every edition: %', r; END IF;
  IF r::text ~ 'source_key|reading-source|evidence' THEN RAISE EXCEPTION 'private field in list'; END IF;
  -- 3. show without confirmation is refused and changes nothing; an unprepared edition can never be shown
  PERFORM public.t_expect_fail(format($q$SELECT public.reading_admin_show(%L, false)$q$, ed), 'confirmed');
  PERFORM public.t_expect_fail(format($q$SELECT public.reading_admin_show(%L, true)$q$, ed2), 'prepared');
  RESET ROLE;
  IF (SELECT status FROM public.reading_editions WHERE id = ed) <> 'draft' OR EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = ed) THEN RAISE EXCEPTION 'refused show changed state'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = ed2) THEN RAISE EXCEPTION 'failed show recorded a confirmation'; END IF;
  -- 4. show with confirmation: confirms + publishes, no new version/job, audience unchanged, nothing invented
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_show(ed, true);
  RESET ROLE;
  IF NOT (r->>'published')::boolean OR r->>'audience' <> 'preview' THEN RAISE EXCEPTION 'show result: %', r; END IF;
  SELECT count(*) INTO n FROM public.reading_versions WHERE edition_id = ed; IF n <> 1 THEN RAISE EXCEPTION 'show created a version'; END IF;
  SELECT count(*) INTO n FROM public.reading_jobs WHERE version_id = vid; IF n <> 0 THEN RAISE EXCEPTION 'show created a job'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = ed AND confirmed_by = '22222222-2222-4222-8222-222222222222' AND rights_holder IS NULL AND basis IS NULL AND evidence_note IS NULL AND evidence_key IS NULL) THEN RAISE EXCEPTION 'confirmation wrong'; END IF;
  -- 5. hide, then show again: returns to the same published version, confirmation not asked again
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_hide(ed);
  IF r#>>'{edition,status}' <> 'hidden' THEN RAISE EXCEPTION 'hide: %', r; END IF;
  r := public.reading_admin_show(ed, false);
  RESET ROLE;
  IF NOT (r->>'published')::boolean THEN RAISE EXCEPTION 'show after hide: %', r; END IF;
  IF (SELECT published_version_id FROM public.reading_editions WHERE id = ed) IS DISTINCT FROM vid THEN RAISE EXCEPTION 'show after hide changed the version'; END IF;
  -- 6. anon cannot execute
  IF has_function_privilege('anon', 'public.reading_admin_show(uuid,boolean)', 'execute') OR has_function_privilege('anon', 'public.reading_admin_books(integer)', 'execute') THEN RAISE EXCEPTION 'anon can execute'; END IF;
  RAISE NOTICE 'PASS stage145: list = every edition without private fields; show refuses unconfirmed/unprepared, confirms+publishes with no upload/version/job, hide/show round-trip keeps the version, audience untouched, anon denied';
END $$;
SELECT 'STAGE145 assertions complete' AS result;
