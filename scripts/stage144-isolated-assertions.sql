-- Stage 144 assertions (after stage141/142/143 assertions + STAGE144 on the same throwaway database). Never production.
\set RT 'runner-token-0123456789abcdef0123456789abcdef'
-- helper: queue a version for an edition and let "the runner" claim it; outcome 'ok' | 'unverified' | 'fail'
CREATE FUNCTION public.t144_run(p_edition uuid, p_outcome text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE vid uuid := gen_random_uuid(); seq int; job jsonb; pages jsonb := '[]'::jsonb; i int; tok text := 'runner-token-0123456789abcdef0123456789abcdef';
BEGIN
  SELECT coalesce(max(v.seq), 0) + 1 INTO seq FROM public.reading_versions v WHERE v.edition_id = p_edition;
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, p_edition, seq, 'v' || seq, 'queued', 'reading-source/t144/' || vid, 100);
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (vid, 1, 'queued');
  job := public.reading_runner_claim(tok, 't144');
  IF job->>'versionId' IS DISTINCT FROM vid::text THEN RAISE EXCEPTION 'claimed another job: %', job; END IF;
  IF p_outcome = 'fail' THEN PERFORM public.reading_runner_fail(tok, (job->>'jobId')::uuid, 'bad pdf', false); RETURN vid; END IF;
  FOR i IN 1..3 LOOP
    pages := pages || jsonb_build_array(jsonb_build_object('id','p'||i,'ord',i,'blank',false,'fp',lpad(to_hex(i+100),16,'0'),
      'fit', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.fit.webp','w',1170,'h',1600,'bytes',1000),
      'zoom', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.zoom.webp','w',1945,'h',2660,'bytes',2000)));
  END LOOP;
  PERFORM public.reading_runner_complete(tok, (job->>'jobId')::uuid, jsonb_build_object('sourcePages',3,'pages',pages,'report',jsonb_build_object('verified', p_outcome = 'ok')));
  RETURN vid;
END $$;

DO $$
DECLARE r jsonb; ed uuid; ed2 uuid; ed3 uuid; vid uuid; n int; book bigint; k text := 'client-key-0001'; perm record; m jsonb; first_pub text;
BEGIN
  -- 1. Access: anon, non-admin and admin-without-AAL2 are refused for every new RPC.
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('client-key-x1', NULL, 't', NULL, NULL, true)$q$, 'denied');
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('client-key-x1', NULL, 't', NULL, NULL, true)$q$, 'Admin');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_queue()$q$, 'Admin');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_pending_jobs()$q$, 'Admin');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('client-key-x1', NULL, 't', NULL, NULL, true)$q$, 'AAL2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_cancel_publish(gen_random_uuid())$q$, 'AAL2');
  RESET ROLE;

  -- 2. Without the confirmation nothing is created; a title and a client key are required.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('client-key-x1', NULL, 'No Confirm', NULL, NULL, false)$q$, 'confirmed');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('client-key-x1', NULL, '  ', NULL, NULL, true)$q$, 'title');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit('short', NULL, 'Title', NULL, NULL, true)$q$, 'client key');
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.reading_editions WHERE title IN ('No Confirm', 'Title')) THEN RAISE EXCEPTION 'a refused submit created an edition'; END IF;

  -- 3. Digital-only submit: one edition, preview audience, confirmation by the admin, nothing invented, idempotent on retry.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_submit(k, NULL, ' Digital One ', ' Author A ', NULL, true);
  ed := (r->>'editionId')::uuid;
  IF r->>'audience' <> 'preview' OR r->>'kind' <> 'digital' OR (r->>'intent')::boolean IS NOT TRUE OR (r->>'permissionConfirmed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'submit result wrong: %', r; END IF;
  r := public.reading_admin_submit(k, NULL, 'Different Title On Retry', NULL, NULL, true);
  RESET ROLE;
  IF (r->>'editionId')::uuid <> ed THEN RAISE EXCEPTION 'retry created a second edition'; END IF;
  IF (SELECT count(*) FROM public.reading_editions WHERE client_key = k) <> 1 OR (SELECT title FROM public.reading_editions WHERE id = ed) <> 'Digital One' THEN RAISE EXCEPTION 'retry changed or duplicated the edition'; END IF;
  IF (SELECT count(*) FROM public.reading_events WHERE edition_id = ed AND action = 'edition_created') <> 1 THEN RAISE EXCEPTION 'edition_created must be logged once'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = ed;
  IF perm.rights_holder IS NOT NULL OR perm.basis IS NOT NULL OR perm.evidence_note IS NOT NULL OR perm.evidence_key IS NOT NULL THEN RAISE EXCEPTION 'details were fabricated: %', perm; END IF;
  IF perm.confirmed_by <> '22222222-2222-4222-8222-222222222222'::uuid OR perm.confirmed_at IS NULL THEN RAISE EXCEPTION 'confirming admin/time not recorded'; END IF;

  -- 4. A failed preparation stays unpublished and keeps the intent; a retry that then verifies publishes automatically (preview audience only).
  vid := public.t144_run(ed, 'fail');
  IF (SELECT status FROM public.reading_versions WHERE id = vid) <> 'failed' OR (SELECT status FROM public.reading_editions WHERE id = ed) <> 'draft' THEN RAISE EXCEPTION 'failure must stay unpublished'; END IF;
  IF (SELECT publish_intent_at FROM public.reading_editions WHERE id = ed) IS NULL THEN RAISE EXCEPTION 'failure must keep the intent for a retry'; END IF;
  -- an unverified result is stored but never published
  vid := public.t144_run(ed, 'unverified');
  IF (SELECT status FROM public.reading_editions WHERE id = ed) <> 'draft' THEN RAISE EXCEPTION 'unverified preparation must not publish'; END IF;
  vid := public.t144_run(ed, 'ok');
  IF (SELECT status FROM public.reading_editions WHERE id = ed) <> 'published' OR (SELECT published_version_id FROM public.reading_editions WHERE id = ed) <> vid THEN RAISE EXCEPTION 'verified preparation with intent must publish the newest version'; END IF;
  IF (SELECT publish_intent_at FROM public.reading_editions WHERE id = ed) IS NOT NULL THEN RAISE EXCEPTION 'intent must be cleared after publishing'; END IF;
  IF (SELECT audience FROM public.reading_editions WHERE id = ed) <> 'preview' THEN RAISE EXCEPTION 'auto publish must not change the audience'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_events WHERE edition_id = ed AND action = 'auto_published') THEN RAISE EXCEPTION 'auto_published not logged'; END IF;
  first_pub := (SELECT edition_key FROM public.reading_editions WHERE id = ed);
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_editions() <> '[]'::jsonb OR public.reading_public_edition(first_pub) IS NOT NULL THEN RAISE EXCEPTION 'auto-published preview edition leaked into the public catalog'; END IF;
  RESET ROLE;

  -- 5. Digital-only cover: first page of the published version unless an explicit cover is given.
  m := public._reading_meta((SELECT e FROM public.reading_editions e WHERE id = ed));
  first_pub := '/api/reading/asset/' || (SELECT edition_key FROM public.reading_editions WHERE id = ed) || '/v3/p1/fit.webp';
  IF m->>'cover' <> first_pub THEN RAISE EXCEPTION 'derived cover wrong: % vs %', m->>'cover', first_pub; END IF;

  -- 6. Cancel before publication: the version prepares but is not published.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_submit('client-key-0002', NULL, 'Cancelled One', NULL, 'https://example.com/c.webp', true);
  ed2 := (r->>'editionId')::uuid;
  r := public.reading_admin_cancel_publish(ed2);
  RESET ROLE;
  IF (r->>'intent')::boolean THEN RAISE EXCEPTION 'cancel must clear the intent'; END IF;
  vid := public.t144_run(ed2, 'ok');
  IF (SELECT status FROM public.reading_editions WHERE id = ed2) <> 'draft' OR (SELECT status FROM public.reading_versions WHERE id = vid) <> 'prepared' THEN RAISE EXCEPTION 'a cancelled submit must prepare but not publish'; END IF;
  IF (public._reading_meta((SELECT e FROM public.reading_editions e WHERE id = ed2)))->>'cover' IS DISTINCT FROM 'https://example.com/c.webp' THEN RAISE EXCEPTION 'explicit cover must win'; END IF;

  -- 7. Finish an already prepared version with NO new upload or preparation (the existing-v1 case).
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_submit('client-key-0002', NULL, 'ignored', NULL, NULL, true, true);
  RESET ROLE;
  IF (r->>'editionId')::uuid <> ed2 THEN RAISE EXCEPTION 'same key must find the same edition'; END IF;
  IF (SELECT status FROM public.reading_editions WHERE id = ed2) <> 'published' OR (SELECT published_version_id FROM public.reading_editions WHERE id = ed2) <> vid THEN RAISE EXCEPTION 'publish_ready must publish the prepared version'; END IF;
  IF (SELECT count(*) FROM public.reading_versions WHERE edition_id = ed2) <> 1 OR (SELECT count(*) FROM public.reading_jobs j JOIN public.reading_versions v ON v.id = j.version_id WHERE v.edition_id = ed2) <> 1 THEN RAISE EXCEPTION 'completing must not create versions or jobs'; END IF;

  -- 7b. Finish an existing edition by id (no client key, nothing created).
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_submit(NULL, NULL, NULL, NULL, NULL, true, true, ed2);
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit(NULL, NULL, NULL, NULL, NULL, true, true, gen_random_uuid())$q$, 'not found');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_submit(NULL, NULL, 'T', NULL, NULL, true)$q$, 'client key');
  RESET ROLE;
  IF (r->>'editionId')::uuid <> ed2 OR (SELECT count(*) FROM public.reading_editions WHERE title = 'Cancelled One') <> 1 THEN RAISE EXCEPTION 'finishing by id must not create an edition'; END IF;

  -- 8. Linked store book: reuses the book id; idempotent; refuses an unapproved book; metadata stays linked to the books row.
  SELECT id INTO book FROM public.books WHERE submission_status = 'approved' AND id NOT IN (SELECT book_id FROM public.reading_editions WHERE book_id IS NOT NULL) ORDER BY id LIMIT 1;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_submit('client-key-0003', book, 'ignored', 'ignored', NULL, true);
  ed3 := (r->>'editionId')::uuid;
  IF r->>'kind' <> 'book' OR (r->>'bookId')::bigint <> book OR r->>'title' <> (SELECT btrim(title) FROM public.books WHERE id = book) THEN RAISE EXCEPTION 'book link wrong: %', r; END IF;
  r := public.reading_admin_submit('client-key-0004', book, 'ignored', 'ignored', NULL, true);
  RESET ROLE;
  IF (r->>'editionId')::uuid <> ed3 OR (SELECT count(*) FROM public.reading_editions WHERE book_id = book) <> 1 THEN RAISE EXCEPTION 'a book got a second reading edition'; END IF;
  UPDATE public.books SET submission_status = 'pending' WHERE id = book;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_submit(%L, %L, NULL, NULL, NULL, true)', 'client-key-0005', book), 'approved');
  RESET ROLE;
  UPDATE public.books SET submission_status = 'approved' WHERE id = book;
  UPDATE public.books SET title = title || ' (edited)' WHERE id = book;
  IF (public._reading_progress_json(ed3))->>'title' NOT LIKE '%(edited)' THEN RAISE EXCEPTION 'catalog updates must show in the reading edition'; END IF;

  -- 9. Status + queue: unfinished first; published ones included; nothing for non-admins.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_queue();
  IF jsonb_typeof(r) <> 'array' OR jsonb_array_length(r) < 3 THEN RAISE EXCEPTION 'queue wrong: %', r; END IF;
  IF public.reading_admin_progress(ed)->>'status' <> 'published' THEN RAISE EXCEPTION 'progress wrong'; END IF;
  n := public.reading_admin_pending_jobs();
  IF n <> 0 THEN RAISE EXCEPTION 'no job should be queued, got %', n; END IF;
  RESET ROLE;

  -- 10. Nothing here made anything public.
  IF EXISTS (SELECT 1 FROM public.reading_editions WHERE audience <> 'preview' AND client_key IS NOT NULL) THEN RAISE EXCEPTION 'submit must never create a public edition'; END IF;
  RAISE NOTICE 'PASS stage144: submit idempotent + confirmation recorded without invented details, failure/unverified stay unpublished, verified auto-publishes (preview only), cancel, finish-prepared without re-upload, book link reuse, derived cover, AAL2';
END $$;
DROP FUNCTION public.t144_run(uuid, text);
