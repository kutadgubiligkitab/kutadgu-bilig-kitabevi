-- Stage 156 assertions (after 141-150 + 154 + 155 + 156 on a fresh throwaway database). Never production.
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
CREATE FUNCTION public.t_check(p_ok boolean, p_what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'STAGE156 FAIL: %', p_what; END IF; END $$;
GRANT EXECUTE ON FUNCTION public.t_as_user(text,text,text), public.t_expect_fail(text,text), public.t_check(boolean,text) TO PUBLIC;
INSERT INTO public.reading_runner_tokens (label, token_sha256) VALUES ('t156', encode(sha256(convert_to('runner-token-0123456789abcdef0123456789abcdef','UTF8')),'hex'));

-- a version with its running preparation job
CREATE FUNCTION public.t_version(p_ed uuid, p_seq int) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE vid uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_bytes)
    VALUES (vid, p_ed, p_seq, 'v' || p_seq, 'preparing', 'reading-source/t156/' || vid, 10);
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (vid, 1, 'running');
  RETURN vid;
END $$;
-- what the preparation runner sends when it finishes a one-page version
CREATE FUNCTION public.t_complete(p_vid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE jid uuid; pre text := 'reading-pages/' || p_vid || '/';
BEGIN
  SELECT id INTO jid FROM public.reading_jobs WHERE version_id = p_vid AND status = 'running';
  PERFORM public.reading_runner_complete('runner-token-0123456789abcdef0123456789abcdef', jid, jsonb_build_object(
    'sourcePages', 1, 'sourceSha256', repeat('a', 64), 'report', jsonb_build_object('verified', true),
    'cover', jsonb_build_object('key', pre || 'cover.webp'),
    'pages', jsonb_build_array(jsonb_build_object('ord', 1, 'id', 'p1', 'fp', '0123456789abcdef',
      'fit', jsonb_build_object('key', pre || 'p1.fit.webp', 'w', 10, 'h', 10, 'bytes', 5)))));
END $$;
-- a public book that customers are reading (version 1)
CREATE FUNCTION public.t_public_book(p_key text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE ed uuid := gen_random_uuid(); v1 uuid;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, audience) VALUES (ed, p_key, 'digital', 'Book ' || p_key, 'public');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  v1 := public.t_version(ed, 1);
  PERFORM public.t_complete(v1);
  PERFORM public._reading_publish_core(ed, v1);
  RETURN ed;
END $$;

\set ADMIN '22222222-2222-4222-8222-222222222222'

-- 1. Replacing the PDF of a public book: submit and preparation leave the customer's version alone.
DO $$
DECLARE ed uuid; v1 uuid; v2 uuid; e public.reading_editions; p jsonb;
BEGIN
  ed := public.t_public_book('dg-t156a');
  SELECT published_version_id INTO v1 FROM public.reading_editions WHERE id = ed;
  v2 := public.t_version(ed, 2);
  UPDATE public.reading_editions SET publish_intent_at = now(), publish_intent_by = '22222222-2222-4222-8222-222222222222' WHERE id = ed;  -- left by an older admin page
  PERFORM public.t_complete(v2);
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.published_version_id = v1 AND e.status = 'published', 'preparing a new version changed the public book');
  PERFORM public.t_check(e.publish_intent_at IS NULL, 'intent left on a public book');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  p := public.reading_admin_submit(NULL, NULL, NULL, NULL, NULL, true, true, ed);
  RESET ROLE;
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.published_version_id = v1, 'submit with publish_ready switched a public book');
  PERFORM public.t_check(e.publish_intent_at IS NULL, 'submit set an intent on a public book');
  PERFORM public.t_check(p->>'publishedVersionId' = v1::text AND (p#>>'{version,isPublished}') = 'false', 'progress does not show the waiting version');
  PERFORM public.t_check((SELECT i->>'version' FROM jsonb_array_elements(public.reading_public_editions()) i WHERE i->>'editionId' = 'dg-t156a') = 'v1', 'public list changed');
  -- restore is not a publish
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_show(%L, true)', ed), 'Only a hidden book');
  -- publishing names the version, in one call
  PERFORM public.reading_admin_publish(ed, v2);
  RESET ROLE;
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.published_version_id = v2 AND e.previous_version_id = v1, 'publish did not switch to the named version');
  RAISE NOTICE 'PASS stage 156 replacement of a public book waits for publish';
END $$;

-- 2. Hidden book replacement: stays hidden with its old version; restore brings back the old one, publish the new one.
DO $$
DECLARE ed uuid; v1 uuid; v2 uuid; e public.reading_editions; p jsonb;
BEGIN
  ed := public.t_public_book('dg-t156b');
  SELECT published_version_id INTO v1 FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_hide(ed);
  p := public.reading_admin_submit(NULL, NULL, NULL, NULL, NULL, true, false, ed);
  RESET ROLE;
  v2 := public.t_version(ed, 2);
  PERFORM public.t_complete(v2);
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.status = 'hidden' AND e.published_version_id = v1, 'a hidden book came back by itself');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_show(ed, false);
  RESET ROLE;
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.status = 'published' AND e.published_version_id = v1, 'restore published something other than the old version');
  RAISE NOTICE 'PASS stage 156 hidden book replacement, restore keeps the old version';
END $$;

-- 3. Publication race on a preview book: a newer version finishes while staff publish the one they previewed.
DO $$
DECLARE ed uuid := gen_random_uuid(); v1 uuid; v2 uuid; v3 uuid; e public.reading_editions; b jsonb;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, publish_intent_at, publish_intent_by) VALUES (ed, 'dg-t156c', 'digital', 'Preview', now(), '22222222-2222-4222-8222-222222222222');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  v1 := public.t_version(ed, 1);
  PERFORM public.t_complete(v1);
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.audience = 'preview' AND e.published_version_id = v1, 'a new preview book is not marked ready');
  PERFORM public.t_check(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_public_editions()) i WHERE i->>'editionId' = 'dg-t156c'), 'preview book visible to customers');
  -- v2 replaces it after staff previewed v1
  v2 := public.t_version(ed, 2);
  UPDATE public.reading_editions SET publish_intent_at = now(), publish_intent_by = '22222222-2222-4222-8222-222222222222' WHERE id = ed;
  PERFORM public.t_complete(v2);
  b := public.reading_publish_begin(ed, v1);
  PERFORM public.t_check(b->>'versionId' = v1::text, 'publish job is not for the previewed version');
  -- while the job runs, a third version finishes and another publish is tried
  v3 := public.t_version(ed, 3);
  UPDATE public.reading_editions SET publish_intent_at = now(), publish_intent_by = '22222222-2222-4222-8222-222222222222' WHERE id = ed;
  PERFORM public.t_complete(v3);
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.published_version_id = v1, 'preparation moved the version under a running publish job');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish(%L, %L)', ed, v2), 'Another publish or delete');
  RESET ROLE;
  PERFORM public.t_expect_fail(format('SELECT public.reading_publish_begin(%L, %L)', ed, v2), 'Another publish or delete');
  PERFORM public.reading_publish_record((b->>'jobId')::uuid, (b->>'leaseToken')::uuid, 'verified', '', 1, '[{"key":"k","size":5}]'::jsonb);
  PERFORM public.reading_publish_mark_public((b->>'jobId')::uuid, (b->>'leaseToken')::uuid);
  SELECT * INTO e FROM public.reading_editions WHERE id = ed;
  PERFORM public.t_check(e.audience = 'public' AND e.published_version_id = v1, 'published something other than the previewed version');
  PERFORM public.t_check((SELECT i->>'version' FROM jsonb_array_elements(public.reading_public_editions()) i WHERE i->>'editionId' = 'dg-t156c') = 'v1', 'customers see the wrong version');
  RAISE NOTICE 'PASS stage 156 publication race: exactly the previewed version goes public';
END $$;
