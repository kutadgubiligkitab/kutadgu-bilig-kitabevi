-- Stage 141 assertions on a throwaway database. Never production.
\set ON_ERROR_STOP on
INSERT INTO public.books (title, author, price, image_url, stock, submission_status) VALUES ('Pending Book', 'P', 1, '/p.webp', 5, 'pending');
CREATE TABLE public.ctx (k text PRIMARY KEY, v text);
GRANT ALL ON public.ctx TO PUBLIC;


CREATE FUNCTION public.t_as_user(p_sub text, p_aal text, p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN p_role = 'service_role' THEN 'authenticated' ELSE p_role END);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '{"role":"anon"}' ELSE format('{"sub":"%s","role":"authenticated","aal":"%s"}', p_sub, p_aal) END, true);
END $$;
CREATE FUNCTION public.t_expect_fail(p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m text;
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN OTHERS THEN m := SQLERRM; END;
  IF m IS NULL THEN RAISE EXCEPTION 'EXPECTED FAILURE but succeeded: %', p_sql; END IF;
  IF m NOT ILIKE '%' || p_like || '%' THEN RAISE EXCEPTION 'wrong error for [%]: got [%] wanted like [%]', p_sql, m, p_like; END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.t_as_user(text,text,text), public.t_expect_fail(text,text) TO PUBLIC;
\set ADMIN '22222222-2222-4222-8222-222222222222'
\set USER1 '11111111-1111-4111-8111-111111111111'
\set RTOKEN 'runner-token-0123456789abcdef0123456789abcdef'
INSERT INTO public.reading_runner_tokens (label, token_sha256) VALUES ('t', encode(sha256(convert_to(:'RTOKEN','UTF8')),'hex'));

-- 1. Direct table access is impossible for every API role.
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_editions','reading_versions','reading_pages','reading_uploads','reading_upload_parts','reading_permissions','reading_jobs','reading_runner_tokens','reading_events'] LOOP
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      PERFORM public.t_expect_fail(format('SET LOCAL ROLE %I; SELECT * FROM public.%I', r, t), 'permission denied');
      RESET ROLE;
    END LOOP;
  END LOOP;
END $$;

-- 2. Admin RPCs: anon, a plain user and an admin without AAL2 are all refused.
DO $$
DECLARE c int := 0; sub text; aal text;
BEGIN
  FOR sub, aal IN VALUES (NULL,'aal2'), ('11111111-1111-4111-8111-111111111111','aal2'), ('22222222-2222-4222-8222-222222222222','aal1') LOOP
    PERFORM public.t_as_user(sub, aal, CASE WHEN sub IS NULL THEN 'anon' ELSE 'authenticated' END);
    PERFORM public.t_expect_fail('SELECT public.reading_admin_ensure_edition_for_book(1)', CASE WHEN sub IS NULL THEN 'permission denied' ELSE 'required' END);
    IF sub IS NOT NULL THEN
      PERFORM public.t_expect_fail('SELECT public.reading_admin_list()', 'required');
      PERFORM public.t_expect_fail('SELECT public.reading_admin_create_digital(''x'',''y'',NULL)', 'required');
      PERFORM public.t_expect_fail($q$SELECT public.reading_admin_publish(gen_random_uuid(), gen_random_uuid())$q$, 'required');
      PERFORM public.t_expect_fail($q$SELECT public.reading_admin_preview_manifest(gen_random_uuid())$q$, 'required');
    END IF;
    RESET ROLE; c := c + 1;
  END LOOP;
  RAISE NOTICE 'PASS authz: % denied identities', c;
END $$;

-- 3. Runner RPCs reject bad tokens and anon cannot use admin tokens.
DO $$
BEGIN
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail($q$SELECT public.reading_runner_claim('wrong-token-wrong-token-wrong-token-1234')$q$, 'not authorised');
  PERFORM public.t_expect_fail($q$SELECT public.reading_runner_claim('short')$q$, 'not authorised');
  RESET ROLE;
  RAISE NOTICE 'PASS runner token rejected';
END $$;

-- 4. Attach reading to an existing book; pending book refused; one edition per book.
DO $$
DECLARE r jsonb; r2 jsonb;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  r := public.reading_admin_ensure_edition_for_book(1);
  r2 := public.reading_admin_ensure_edition_for_book(1);
  IF r->'edition'->>'id' <> r2->'edition'->>'id' THEN RAISE EXCEPTION 'second ensure created another edition'; END IF;
  IF r->'edition'->'meta'->>'title' <> 'Book 1' THEN RAISE EXCEPTION 'meta not from book: %', r; END IF;
  PERFORM public.t_expect_fail('SELECT public.reading_admin_ensure_edition_for_book(51)', 'approved');
  PERFORM public.t_expect_fail('SELECT public.reading_admin_ensure_edition_for_book(9999)', 'not found');
  RESET ROLE;
  INSERT INTO public.ctx VALUES ('ed', r->'edition'->>'id');
  RAISE NOTICE 'PASS attach existing book (one edition per book, pending book refused)';
END $$;

-- 5. Interrupted upload: incomplete refuses completion; resume state lists recorded parts; abort discards.
DO $$
DECLARE ed uuid := (SELECT v FROM public.ctx WHERE k='ed')::uuid; b jsonb; up uuid; st jsonb;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  b := public.reading_admin_begin_version(ed, 'a.pdf', 12000000, 5242880);   -- 3 parts
  up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_attach_r2_upload(up, 'r2-upload-1');
  PERFORM public.reading_admin_record_part(up, 1, 'e1', 5242880);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_record_part(%L, 3, ''e3'', 5242880)', up), 'last part');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_record_part(%L, 2, ''e2'', 100)', up), 'short');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_complete_upload(%L, 12000000)', up), 'incomplete');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_begin_version(%L, ''b.pdf'', 100000, 5242880)', ed), 'unfinished');
  st := public.reading_admin_open_upload(ed);
  IF jsonb_array_length(st->'parts') <> 1 OR st->>'r2UploadId' <> 'r2-upload-1' THEN RAISE EXCEPTION 'resume state wrong: %', st; END IF;
  PERFORM public.reading_admin_abort_upload(up);
  IF public.reading_admin_open_upload(ed) IS NOT NULL THEN RAISE EXCEPTION 'aborted upload still open'; END IF;
  RESET ROLE;
  RAISE NOTICE 'PASS interrupted upload (resume state, incomplete refused, abort)';
END $$;

-- 6. Full path: upload -> prepare (runner) -> unpublishable until verified/permitted -> publish.
DO $$
DECLARE ed uuid := (SELECT v FROM public.ctx WHERE k='ed')::uuid; b jsonb; up uuid; vid uuid; job jsonb; pages jsonb; i int; res jsonb;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  b := public.reading_admin_begin_version(ed, 'book.pdf', 12000000, 5242880);
  up := (b->>'uploadId')::uuid; vid := (b->>'versionId')::uuid;
  PERFORM public.reading_admin_attach_r2_upload(up, 'r2-upload-2');
  PERFORM public.reading_admin_record_part(up, 1, 'e1', 5242880);
  PERFORM public.reading_admin_record_part(up, 2, 'e2', 5242880);
  PERFORM public.reading_admin_record_part(up, 3, 'e3', 1514240);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_complete_upload(%L, 11999999)', up), 'size');
  PERFORM public.reading_admin_complete_upload(up, 12000000);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, vid), 'prepared');
  RESET ROLE;
  INSERT INTO public.ctx VALUES ('v1', vid::text);

  -- runner claims, a failure leaves nothing partial
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  job := public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'test');
  IF job->>'sourceKey' IS NULL OR (job->>'versionId')::uuid <> vid THEN RAISE EXCEPTION 'claim wrong: %', job; END IF;
  PERFORM public.reading_runner_fail('runner-token-0123456789abcdef0123456789abcdef', (job->>'jobId')::uuid, 'pdftoppm crashed on page 7', true);
  RESET ROLE;
  IF (SELECT status FROM public.reading_versions WHERE id = vid) <> 'queued' THEN RAISE EXCEPTION 'retryable failure should requeue'; END IF;
  IF (SELECT count(*) FROM public.reading_pages WHERE version_id = vid) <> 0 THEN RAISE EXCEPTION 'partial pages remain'; END IF;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  job := public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'test');
  PERFORM public.reading_runner_fail('runner-token-0123456789abcdef0123456789abcdef', (job->>'jobId')::uuid, 'bad pdf', false);
  RESET ROLE;
  IF (SELECT status FROM public.reading_versions WHERE id = vid) <> 'failed' THEN RAISE EXCEPTION 'non-retryable failure should fail version'; END IF;

  -- admin retries; runner completes with an invalid result first (gap), nothing stored; then a good one
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.reading_admin_retry_preparation(vid);
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, vid), 'prepared');
  RESET ROLE;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  job := public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'test');
  pages := '[]'::jsonb;
  FOR i IN 1..4 LOOP
    pages := pages || jsonb_build_array(jsonb_build_object('id','p'||i,'ord',CASE WHEN i=3 THEN 4 ELSE i END,'blank',false,'fp',lpad(to_hex(i),16,'0'),
      'fit', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.fit.webp','w',1170,'h',1600,'bytes',1000),
      'zoom', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.zoom.webp','w',1945,'h',2660,'bytes',2000)));
  END LOOP;
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, %L::jsonb)', 'runner-token-0123456789abcdef0123456789abcdef', job->>'jobId',
     jsonb_build_object('sourcePages',4,'pages',pages,'report',jsonb_build_object('verified',true))), 'source order');
  RESET ROLE;
  IF (SELECT count(*) FROM public.reading_pages WHERE version_id = vid) <> 0 THEN RAISE EXCEPTION 'gap result left partial pages'; END IF;
  pages := '[]'::jsonb;
  FOR i IN 1..4 LOOP
    pages := pages || jsonb_build_array(jsonb_build_object('id','p'||i,'ord',i,'blank',i=4,'fp',lpad(to_hex(i),16,'0'),
      'fit', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.fit.webp','w',1170,'h',1600,'bytes',1000),
      'zoom', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.zoom.webp','w',1945,'h',2660,'bytes',2000)));
  END LOOP;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  -- an unverified result is stored as prepared but stays unpublishable
  res := public.reading_runner_complete('runner-token-0123456789abcdef0123456789abcdef', (job->>'jobId')::uuid, jsonb_build_object('sourcePages',4,'pages',pages,'report',jsonb_build_object('verified',false)));
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, vid), 'verified');
  RESET ROLE;
  UPDATE public.reading_versions SET verified_at = now() WHERE id = vid;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, vid), 'Permission');
  PERFORM public.reading_admin_set_permission(ed, 'Rights Holder', 'owned', 'evidence', NULL, true);
  PERFORM public.reading_admin_publish(ed, vid);
  RESET ROLE;
  RAISE NOTICE 'PASS upload->prepare->publish gating (incomplete/unverified/unpermitted never publishable; failure leaves no partial pages)';
END $$;

-- 7. Public view: fields, privacy, stock independence, linked metadata, unapproved book.
DO $$
DECLARE l jsonb; e jsonb; txt text;
BEGIN
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  l := public.reading_public_editions();
  e := public.reading_public_edition('bk-1');
  RESET ROLE;
  IF jsonb_array_length(l) <> 1 OR l->0->>'title' <> 'Book 1' OR l->0->>'version' <> 'v2' THEN RAISE EXCEPTION 'catalog wrong: %', l; END IF;
  IF jsonb_array_length(e->'pages') <> 4 THEN RAISE EXCEPTION 'manifest pages wrong'; END IF;
  txt := l::text || e::text;
  IF txt ~* '(source|reading-source|reading-pages|\.pdf|rights|evidence|runner|fingerprint|created_by|fit_key|zoom_key|"fp")' THEN RAISE EXCEPTION 'private field leaked: %', txt; END IF;
  -- stock / sales visibility independence
  UPDATE public.books SET is_active = false, stock = 0 WHERE id = 1;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF jsonb_array_length(public.reading_public_editions()) <> 1 THEN RAISE EXCEPTION 'reading must not depend on stock/is_active'; END IF;
  RESET ROLE;
  -- linked metadata follows the book
  UPDATE public.books SET title = 'Renamed Book', author = 'New Author' WHERE id = 1;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_editions()->0->>'title' <> 'Renamed Book' THEN RAISE EXCEPTION 'metadata not live-linked'; END IF;
  RESET ROLE;
  -- book falls out of approved: edition disappears and its pages are not served (no unreviewed leak)
  UPDATE public.books SET submission_status = 'pending', title = 'UNREVIEWED SECRET TITLE' WHERE id = 1;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_editions()::text ILIKE '%UNREVIEWED%' OR jsonb_array_length(public.reading_public_editions()) <> 0 THEN RAISE EXCEPTION 'unapproved edit leaked'; END IF;
  IF public.reading_public_edition('bk-1') IS NOT NULL THEN RAISE EXCEPTION 'unapproved book edition served'; END IF;
  IF public.reading_public_asset('bk-1','v2','p1','fit') IS NOT NULL THEN RAISE EXCEPTION 'unapproved book asset served'; END IF;
  RESET ROLE;
  UPDATE public.books SET submission_status = 'approved', title = 'Renamed Book' WHERE id = 1;
  RAISE NOTICE 'PASS public fields, no private leak, stock independence, linked metadata, unapproved edit not exposed';
END $$;

-- 8. Replacement: v3 prepared+verified, publish switches atomically; v2 kept for rollback (1h grace); hide serves nothing.
DO $$
DECLARE ed uuid := (SELECT v FROM public.ctx WHERE k='ed')::uuid; v2 uuid := (SELECT v FROM public.ctx WHERE k='v1')::uuid; b jsonb; vid uuid; up uuid; job jsonb; pages jsonb := '[]'::jsonb; i int; k text;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  b := public.reading_admin_begin_version(ed, 'book2.pdf', 6000000, 5242880); vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_attach_r2_upload(up, 'r2-3');
  PERFORM public.reading_admin_record_part(up, 1, 'a', 5242880); PERFORM public.reading_admin_record_part(up, 2, 'b', 757120);
  PERFORM public.reading_admin_complete_upload(up, 6000000);
  RESET ROLE;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  job := public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'test');
  FOR i IN 1..4 LOOP
    pages := pages || jsonb_build_array(jsonb_build_object('id','p'||i,'ord',i,'blank',false,'fp',lpad(to_hex(i),16,'0'),
      'fit', jsonb_build_object('key','reading-pages/'||vid||'/p'||i||'.fit.webp','w',1170,'h',1600,'bytes',500)));
  END LOOP;
  PERFORM public.reading_runner_complete('runner-token-0123456789abcdef0123456789abcdef', (job->>'jobId')::uuid, jsonb_build_object('sourcePages',4,'pages',pages,'report',jsonb_build_object('verified',true)));
  RESET ROLE;
  IF (job->'previous') IS NULL OR jsonb_array_length(job->'previous') <> 4 THEN RAISE EXCEPTION 'runner not given previous fingerprints: %', job->'previous'; END IF;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  -- still serving v2 until the switch
  RESET ROLE;
  PERFORM public.t_as_user(NULL,NULL,'anon');
  IF public.reading_public_asset('bk-1','v2','p1','fit') IS NULL THEN RAISE EXCEPTION 'v2 should still serve'; END IF;
  IF public.reading_public_asset('bk-1','v3','p1','fit') IS NOT NULL THEN RAISE EXCEPTION 'unpublished v3 must not serve'; END IF;
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.reading_admin_publish(ed, vid);
  RESET ROLE;
  PERFORM public.t_as_user(NULL,NULL,'anon');
  IF public.reading_public_editions()->0->>'version' <> 'v3' THEN RAISE EXCEPTION 'switch failed'; END IF;
  IF public.reading_public_asset('bk-1','v3','p1','fit') IS NULL THEN RAISE EXCEPTION 'v3 should serve'; END IF;
  IF public.reading_public_asset('bk-1','v2','p1','fit') IS NULL THEN RAISE EXCEPTION 'v2 should serve inside grace'; END IF;
  RESET ROLE;
  UPDATE public.reading_versions SET superseded_at = now() - interval '2 hours' WHERE id = v2;
  PERFORM public.t_as_user(NULL,NULL,'anon');
  IF public.reading_public_asset('bk-1','v2','p1','fit') IS NOT NULL THEN RAISE EXCEPTION 'superseded v2 must stop after grace'; END IF;
  RESET ROLE;
  -- rollback to v2 then back to v3
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.reading_admin_publish(ed, v2);
  RESET ROLE;
  IF (SELECT published_version_id FROM public.reading_editions WHERE id = ed) <> v2 OR (SELECT previous_version_id FROM public.reading_editions WHERE id = ed) <> vid THEN RAISE EXCEPTION 'rollback pointers wrong'; END IF;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_discard_version(%L)', v2), 'cannot be discarded');
  PERFORM public.reading_admin_publish(ed, vid);
  -- hide
  PERFORM public.reading_admin_hide(ed);
  RESET ROLE;
  PERFORM public.t_as_user(NULL,NULL,'anon');
  IF jsonb_array_length(public.reading_public_editions()) <> 0 THEN RAISE EXCEPTION 'hidden edition listed'; END IF;
  IF public.reading_public_edition('bk-1') IS NOT NULL THEN RAISE EXCEPTION 'hidden manifest served'; END IF;
  FOREACH k IN ARRAY ARRAY['v2','v3'] LOOP
    IF public.reading_public_asset('bk-1',k,'p1','fit') IS NOT NULL THEN RAISE EXCEPTION 'hidden edition asset served (%)', k; END IF;
  END LOOP;
  RESET ROLE;
  -- un-hide by republishing the same version
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.reading_admin_publish(ed, vid);
  RESET ROLE;
  PERFORM public.t_as_user(NULL,NULL,'anon');
  IF jsonb_array_length(public.reading_public_editions()) <> 1 THEN RAISE EXCEPTION 'unhide failed'; END IF;
  RESET ROLE;
  RAISE NOTICE 'PASS replace (atomic switch), grace window, rollback, hide, unhide';
END $$;

-- 9. Digital-only edition.
DO $$
DECLARE r jsonb; ed uuid;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_create_digital('  ', 'a', NULL)$q$, 'title');
  r := public.reading_admin_create_digital('Digital Only', 'Some Author', 'https://example.com/c.webp');
  ed := (r->'edition'->>'id')::uuid;
  IF r->'edition'->>'kind' <> 'digital' OR r->'edition'->>'bookId' IS NOT NULL THEN RAISE EXCEPTION 'digital edition wrong: %', r; END IF;
  r := public.reading_admin_update_digital(ed, 'Digital Only 2', 'A', NULL);
  IF r->'edition'->'meta'->>'title' <> 'Digital Only 2' THEN RAISE EXCEPTION 'update failed'; END IF;
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_update_digital(%L, ''x'', NULL, NULL)', (SELECT v FROM public.ctx WHERE k='ed')), 'take their metadata');
  RESET ROLE;
  RAISE NOTICE 'PASS digital-only edition';
END $$;

-- 10. Hard constraints: books cannot be deleted while an edition exists.
DO $$
BEGIN
  PERFORM public.t_expect_fail('DELETE FROM public.books WHERE id = 1', 'foreign key');
  RAISE NOTICE 'PASS book delete restricted';
END $$;
-- 11. A runner that dies: its lease expires, the job is failed, re-queued once more, and gives up after 3 attempts.
DO $$
DECLARE ed uuid; vid uuid; job jsonb; n int;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  ed := (public.reading_admin_create_digital('Lease Test', NULL, NULL)->'edition'->>'id')::uuid;
  RESET ROLE;
  vid := gen_random_uuid();
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, ed, 1, 'v1', 'queued', 'reading-source/lease/' || vid || '.pdf', 100);
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (vid, 1, 'queued');
  FOR n IN 1..3 LOOP
    PERFORM public.t_as_user(NULL, NULL, 'anon');
    job := public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'dies');
    RESET ROLE;
    IF job IS NULL OR (job->>'attempt')::int <> n THEN RAISE EXCEPTION 'attempt % not claimed, got %', n, job; END IF;
    UPDATE public.reading_jobs SET lease_until = now() - interval '1 minute' WHERE id = (job->>'jobId')::uuid;   -- the runner died
  END LOOP;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_runner_claim('runner-token-0123456789abcdef0123456789abcdef', 'dies') IS NOT NULL THEN RAISE EXCEPTION 'a 4th attempt must not be offered'; END IF;
  RESET ROLE;
  IF (SELECT status FROM public.reading_versions WHERE id = vid) <> 'failed' THEN RAISE EXCEPTION 'version state after 3 dead runners: %', (SELECT status FROM public.reading_versions WHERE id = vid); END IF;
  RAISE NOTICE 'PASS dead runner: lease expiry re-queues up to 3 attempts, then stops (version status=%)', (SELECT status FROM public.reading_versions WHERE id = vid);
END $$;

-- 12. Admin-only access (an active book-staff member is not an admin) and permission records without any mandatory document.
CREATE TABLE public.book_staff_users (user_id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
INSERT INTO public.book_staff_users VALUES ('11111111-1111-4111-8111-111111111111', true);
CREATE FUNCTION public.is_kutadgu_book_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.book_staff_users WHERE user_id = auth.uid() AND active) $$;
GRANT EXECUTE ON FUNCTION public.is_kutadgu_book_staff() TO authenticated;
DO $$
DECLARE ed uuid; r jsonb; b text;
BEGIN
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111','aal2');
  IF NOT public.is_kutadgu_book_staff() OR public.is_kutadgu_admin() THEN RAISE EXCEPTION 'fixture: user must be staff and not admin'; END IF;
  PERFORM public.t_expect_fail('SELECT public.reading_admin_list()', 'Admin permission required');
  PERFORM public.t_expect_fail('SELECT public.reading_admin_ensure_edition_for_book(1)', 'Admin permission required');
  PERFORM public.t_expect_fail($q$SELECT public.reading_admin_set_permission(gen_random_uuid(), 'x', 'owned', NULL, NULL, true)$q$, 'Admin permission required');
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  ed := (public.reading_admin_create_digital('Permission Bases', NULL, NULL)->'edition'->>'id')::uuid;
  FOREACH b IN ARRAY ARRAY['oral_permission','supplied_by_author','supplied_by_publisher','owned','licensed','permission_letter','public_domain'] LOOP
    -- no note and no evidence document: confirmation must still work
    r := public.reading_admin_set_permission(ed, 'Holder', b, NULL, NULL, true);
    IF NOT (r->'permission'->>'confirmed')::boolean OR r->'permission'->>'basis' <> b OR r->'permission'->>'evidenceKey' IS NOT NULL THEN RAISE EXCEPTION 'basis % not confirmable without a document: %', b, r->'permission'; END IF;
  END LOOP;
  r := public.reading_admin_set_permission(ed, 'Author Y', 'oral_permission', 'Agreed by phone on 2026-12-01; message kept by the shop.', NULL, true);
  IF r->'permission'->>'note' NOT LIKE 'Agreed by phone%' THEN RAISE EXCEPTION 'note not kept'; END IF;
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_permission(%L, ''x'', ''whatever'', NULL, NULL, false)', ed), 'check constraint');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_permission(%L, '''', ''oral_permission'', ''note'', NULL, true)', ed), 'rights holder');
  RESET ROLE;
  RAISE NOTICE 'PASS admin-only (book staff refused) and permission bases without a mandatory document';
END $$;

-- 13. Idle check, token handling, and a late ("zombie") runner can neither complete nor disturb the replacement attempt.
DO $$
DECLARE ed uuid; vid uuid; job1 jsonb; job2 jsonb; res jsonb; pages jsonb; tk text := 'runner-token-0123456789abcdef0123456789abcdef';
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  ed := (public.reading_admin_create_digital('Zombie Test', NULL, NULL)->'edition'->>'id')::uuid;
  RESET ROLE;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail($q$SELECT public.reading_runner_pending('short')$q$, 'not authorised');
  PERFORM public.t_expect_fail($q$SELECT public.reading_runner_pending('x123456789012345678901234567890123456789')$q$, 'not authorised');
  IF public.reading_runner_pending(tk) <> 0 THEN RAISE EXCEPTION 'idle check must be 0 with an empty queue'; END IF;
  RESET ROLE;
  vid := gen_random_uuid();
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes) VALUES (vid, ed, 1, 'v1', 'queued', 'reading-source/z/' || vid || '.pdf', 100);
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (vid, 1, 'queued');
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_runner_pending(tk) <> 1 THEN RAISE EXCEPTION 'idle check must see the queued job'; END IF;
  job1 := public.reading_runner_claim(tk, 'zombie');
  IF public.reading_runner_pending(tk) <> 0 THEN RAISE EXCEPTION 'a running job with a live lease is not pending'; END IF;
  RESET ROLE;
  UPDATE public.reading_jobs SET lease_until = now() - interval '1 minute' WHERE id = (job1->>'jobId')::uuid;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_runner_pending(tk) <> 1 THEN RAISE EXCEPTION 'an expired lease must count as pending'; END IF;
  job2 := public.reading_runner_claim(tk, 'replacement');
  IF (job2->>'attempt')::int <> 2 OR job2->>'versionId' <> job1->>'versionId' THEN RAISE EXCEPTION 'replacement attempt not offered: %', job2; END IF;
  pages := jsonb_build_array(jsonb_build_object('id','p1','ord',1,'blank',false,'fp','0000000000000001',
    'fit', jsonb_build_object('key','reading-pages/'||vid||'/a2/p1.fit.webp','w',10,'h',10,'bytes',1)));
  -- the zombie finishes late: refused, and it cannot report failure on the job that was already failed for it either
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, %L::jsonb)', tk, job1->>'jobId',
    jsonb_build_object('sourcePages',1,'pages',pages,'report',jsonb_build_object('verified',true))::text), 'not running');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_fail(%L, %L, ''late'', true)', tk, job1->>'jobId'), 'not running');
  -- keys outside the version prefix are refused even from a valid runner
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, %L::jsonb)', tk, job2->>'jobId',
    jsonb_build_object('sourcePages',1,'pages',jsonb_build_array(jsonb_build_object('id','p1','ord',1,'blank',false,'fp','0000000000000001',
      'fit', jsonb_build_object('key','reading-pages/other/p1.fit.webp','w',10,'h',10,'bytes',1))),'report',jsonb_build_object('verified',true))::text), 'outside the version prefix');
  res := public.reading_runner_complete(tk, (job2->>'jobId')::uuid, jsonb_build_object('sourcePages',1,'pages',pages,'report',jsonb_build_object('verified',true)));
  RESET ROLE;
  IF (SELECT status FROM public.reading_versions WHERE id = vid) <> 'prepared' THEN RAISE EXCEPTION 'replacement attempt did not complete'; END IF;
  -- a deactivated token is refused everywhere
  UPDATE public.reading_runner_tokens SET active = false;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_claim(%L, ''x'')', tk), 'not authorised');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_snapshot(%L)', tk), 'not authorised');
  RESET ROLE;
  UPDATE public.reading_runner_tokens SET active = true;
  RAISE NOTICE 'PASS idle check, zombie runner refused, foreign prefix refused, deactivated token refused';
END $$;

-- 14. Retention: protections are enforced by the database, not only by the planner.
DO $$
DECLARE ed uuid; v1 uuid := gen_random_uuid(); v2 uuid := gen_random_uuid(); v3 uuid := gen_random_uuid(); v5 uuid := gen_random_uuid(); v6 uuid := gen_random_uuid(); v7 uuid := gen_random_uuid(); v8 uuid := gen_random_uuid();
        r jsonb; tk text := 'runner-token-0123456789abcdef0123456789abcdef'; snap jsonb; keys text;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  ed := (public.reading_admin_create_digital('Retention Test', NULL, NULL)->'edition'->>'id')::uuid;
  RESET ROLE;
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes, page_count, verified_at, prepared_at, superseded_at, updated_at, created_at) VALUES
    (v1, ed, 1, 'v1', 'prepared', 'reading-source/r/'||v1||'.pdf', 100, 2, now()-interval '60 days', now()-interval '60 days', now()-interval '40 days', now()-interval '40 days', now()-interval '60 days'),
    (v2, ed, 2, 'v2', 'prepared', 'reading-source/r/'||v2||'.pdf', 100, 1, now()-interval '30 days', now()-interval '30 days', now()-interval '20 days', now()-interval '20 days', now()-interval '30 days'),
    (v3, ed, 3, 'v3', 'prepared', 'reading-source/r/'||v3||'.pdf', 100, 2, now()-interval '10 days', now()-interval '10 days', NULL, now()-interval '10 days', now()-interval '10 days'),
    (v5, ed, 4, 'v5', 'queued',   'reading-source/r/'||v5||'.pdf', 100, NULL, NULL, NULL, NULL, now()-interval '40 days', now()-interval '40 days'),
    (v6, ed, 5, 'v6', 'prepared', 'reading-source/r/'||v6||'.pdf', 100, 1, now()-interval '5 days', now()-interval '5 days', now()-interval '2 hours', now()-interval '2 hours', now()-interval '5 days'),
    (v7, ed, 6, 'v7', 'failed',   'reading-source/r/'||v7||'.pdf', 100, NULL, NULL, NULL, NULL, now()-interval '50 days', now()-interval '50 days');
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (v5, 1, 'queued');
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint, fit_bytes) VALUES
    (v1, 'a', 1, 1, 'reading-pages/'||v1||'/a1/a.fit.webp', 10, 10, '000000000000000a', 10),
    (v1, 'b', 2, 2, 'reading-pages/'||v3||'/a1/SHARED.fit.webp', 10, 10, '000000000000000b', 20),
    (v2, 'a', 1, 1, 'reading-pages/'||v2||'/a1/a.fit.webp', 10, 10, '000000000000000a', 10),
    (v3, 'a', 1, 1, 'reading-pages/'||v3||'/a1/a.fit.webp', 10, 10, '000000000000000a', 10),
    (v3, 'b', 2, 2, 'reading-pages/'||v3||'/a1/SHARED.fit.webp', 10, 10, '000000000000000b', 20),
    (v6, 'a', 1, 1, 'reading-pages/'||v6||'/a1/a.fit.webp', 10, 10, '000000000000000a', 10);
  UPDATE public.reading_editions SET status = 'published', published_version_id = v3, previous_version_id = v2, published_at = now() WHERE id = ed;

  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''pages'')', 'short', v1), 'not authorised');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''pages'')', tk, v3), 'published or rollback');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''source'')', tk, v3), 'published or rollback');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''pages'')', tk, v2), 'published or rollback');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''source'')', tk, v5), 'in progress');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''pages'', interval ''0 seconds'')', tk, v6), 'grace');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''pages'')', tk, v7), 'prepared version');
  PERFORM public.t_expect_fail(format('SELECT public.reading_runner_retention_purge(%L, %L, ''bogus'')', tk, v1), 'Unknown purge kind');
  snap := public.reading_runner_retention_snapshot(tk);
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(snap->'versions') x WHERE x->>'id' = v3::text AND (x->>'isPublished')::boolean AND jsonb_array_length(x->'keys') = 2) THEN RAISE EXCEPTION 'snapshot: published flag/keys wrong'; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(snap->'versions') x WHERE x->>'id' = v2::text AND (x->>'isPrevious')::boolean) THEN RAISE EXCEPTION 'snapshot: previous flag wrong'; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(snap->'versions') x WHERE x->>'id' = v5::text AND (x->>'activeJob')::boolean) THEN RAISE EXCEPTION 'snapshot: activeJob flag wrong'; END IF;
  IF (SELECT count(*) FROM public.reading_versions WHERE edition_id = ed AND status = 'purged') <> 0 THEN RAISE EXCEPTION 'a refused purge changed state'; END IF;

  -- the allowed purge: shared object kept, own object returned, pages gone, version no longer publishable
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  r := public.reading_runner_retention_purge(tk, v1, 'pages');
  RESET ROLE;
  keys := r->>'keys';
  IF keys NOT LIKE '%'||v1||'/a1/a.fit.webp%' OR keys LIKE '%SHARED%' THEN RAISE EXCEPTION 'purge keys wrong (shared object must be kept): %', keys; END IF;
  IF (SELECT status FROM public.reading_versions WHERE id = v1) <> 'purged' OR (SELECT count(*) FROM public.reading_pages WHERE version_id = v1) <> 0 THEN RAISE EXCEPTION 'v1 not purged'; END IF;
  IF (SELECT count(*) FROM public.reading_pages WHERE version_id = v3) <> 2 THEN RAISE EXCEPTION 'retained version lost pages'; END IF;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF NOT coalesce((public.reading_runner_retention_purge(tk, v1, 'pages')->>'already')::boolean, false) THEN RAISE EXCEPTION 'purge must be idempotent'; END IF;
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, v1), 'completely prepared');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_preview_manifest(%L)', v1), 'prepared version');
  r := public.reading_admin_get(ed);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'versions') x WHERE x->>'id' = v1::text AND x->>'status' = 'purged' AND (x->>'publishable')::boolean IS NOT TRUE) THEN RAISE EXCEPTION 'admin view of a purged version wrong'; END IF;
  RESET ROLE;
  -- source purge, after which a version cannot be re-prepared
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  r := public.reading_runner_retention_purge(tk, v1, 'source');
  IF r->>'sourceKey' <> 'reading-source/r/'||v1||'.pdf' THEN RAISE EXCEPTION 'source key wrong'; END IF;
  r := public.reading_runner_retention_purge(tk, v7, 'source');
  RESET ROLE;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_retry_preparation(%L)', v1), 'removed by the retention policy');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_retry_preparation(%L)', v7), 'removed by the retention policy');
  RESET ROLE;
  -- the published edition is still served in full
  SELECT edition_key INTO keys FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  IF public.reading_public_edition(keys) IS NULL THEN RAISE EXCEPTION 'published edition must survive retention'; END IF;
  RESET ROLE;
  DELETE FROM public.reading_jobs WHERE version_id = v5;
  -- a purged version whose PDF is still there can be prepared again; that restarts its retention clock
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes, page_count, superseded_at, pages_purged_at, updated_at)
    VALUES (v8, ed, 7, 'v8', 'purged', 'reading-source/r/'||v8||'.pdf', 100, 1, now()-interval '90 days', now()-interval '60 days', now()-interval '60 days');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222','aal2');
  PERFORM public.reading_admin_retry_preparation(v8);
  RESET ROLE;
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  r := public.reading_runner_claim(tk, 'again');
  IF r->>'versionId' <> v8::text THEN RAISE EXCEPTION 'purged version not re-queued: %', r; END IF;
  PERFORM public.reading_runner_complete(tk, (r->>'jobId')::uuid, jsonb_build_object('sourcePages',1,'report',jsonb_build_object('verified',true),
    'pages', jsonb_build_array(jsonb_build_object('id','p1','ord',1,'blank',false,'fp','0000000000000001','fit', jsonb_build_object('key','reading-pages/'||v8||'/a1/p1.fit.webp','w',10,'h',10,'bytes',1)))));
  RESET ROLE;
  IF (SELECT (status, superseded_at IS NULL, pages_purged_at IS NULL)::text FROM public.reading_versions WHERE id = v8) <> '(prepared,t,t)' THEN
    RAISE EXCEPTION 're-prepared purged version state wrong: %', (SELECT (status, superseded_at IS NULL, pages_purged_at IS NULL)::text FROM public.reading_versions WHERE id = v8);
  END IF;
  RAISE NOTICE 'PASS retention guards: published, rollback, active, grace-period protected; shared object kept; purged version unpublishable; source purge blocks re-preparation';
END $$;
SELECT 'STAGE141 assertions complete' AS result;
