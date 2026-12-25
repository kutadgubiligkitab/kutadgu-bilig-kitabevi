-- Behaviour of Stage 178B on a throwaway database that holds Stages 168 to 178. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000001' || n)::uuid FROM generate_series(1, 6) n;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000011');
CREATE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-00000000001' || n)::uuid $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE pg_temp.uid(n)::text END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.uid(n), 'aal', 'aal1')::text END, true) $$;
CREATE FUNCTION pg_temp.as_admin(aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', pg_temp.uid(1)::text, true), set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(1), 'aal', aal)::text, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

-- ---- switches and rules ----
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(public.reading_forum_config()->'features' = '{"types": false, "long_text": false, "drafts": false, "selected": false, "quotes": false, "rules": false}'::jsonb
  AND public.reading_forum_config()->'ban' = 'null'::jsonb AND public.reading_forum_config()->'rules'->>'body' LIKE '%ئەرز قىلىش%', 'a guest has nothing switched on');
SELECT pg_temp.check(public.reading_forum_config()->'rules'->>'body' NOT LIKE '%24%', 'no promise of 24 hours');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check((public.reading_forum_config()->'features'->>'types')::boolean, 'the shop account has the new parts from the start');
INSERT INTO public.books (id, title, author, submission_status, is_active) OVERRIDING SYSTEM VALUE VALUES (901, 'دۇكان كىتابى', 'ئاپتور', 'approved', true), (902, 'تېخى تەستىقلانمىغان', 'x', 'pending', true);
SELECT pg_temp.as_user(1); SELECT public.reading_rules_accept('Admin', 1);
SELECT pg_temp.as_user(2); SELECT public.reading_rules_accept('Ali', 1);
CREATE FUNCTION pg_temp.wait() RETURNS void LANGUAGE sql AS $$
  UPDATE public.reading_posts SET created_at = created_at - interval '1 minute';
  UPDATE public.reading_post_replies SET created_at = created_at - interval '1 minute' $$;

-- ---- without the switches nothing changes for members ----
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_add('poem', NULL, 'x')$q$) = '22023' AND pg_temp.code($q$SELECT public.reading_post_add(NULL, NULL, 'x')$q$) = '22023', 'no new types yet');
SELECT pg_temp.check(pg_temp.code(format($q$SELECT public.reading_post_add('books', NULL, %L)$q$, repeat('ا', 2001))) = '22023', 'no long text yet');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_draft_save(NULL, '', 't', 'b')$q$) = '22023', 'no drafts yet');
CREATE TEMP TABLE o AS SELECT (public.reading_post_add('books', NULL, E'\n\n  a\n    b  \n\n')->>'id')::uuid AS id;
SELECT pg_temp.check((SELECT body FROM public.reading_posts WHERE id = (SELECT id FROM o)) = E'  a\n    b', 'the lines and their indentation stay');

-- ---- types: optional, «ئىختىيارىي يازما» by default ----
SELECT pg_temp.wait();
SELECT pg_temp.as_admin();
CREATE TEMP TABLE n AS SELECT (public.reading_post_add(NULL, '  ماۋزۇ  ', 'no type')->>'id')::uuid AS id;
SELECT pg_temp.check((SELECT topic = 'free' AND title = 'ماۋزۇ' FROM public.reading_posts WHERE id = (SELECT id FROM n)), 'nothing chosen');
SELECT pg_temp.wait();
CREATE TEMP TABLE po AS SELECT (public.reading_post_add('poem', NULL, 'poem')->>'id')::uuid AS id;
-- the shop sees the old post as «ئىختىيارىي يازما», the member as before; a member sees a new type as «باشقا»
SELECT pg_temp.check(public.reading_post_get((SELECT id FROM o))->'post'->>'topic' = 'free'
  AND jsonb_array_length(public.reading_posts_list('free')->'items') = 2 AND jsonb_array_length(public.reading_posts_list('poem')->'items') = 1
  AND jsonb_array_length(public.reading_feed('free')->'items') = 2, 'filters with types');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_post_get((SELECT id FROM o))->'post'->>'topic' = 'books' AND public.reading_post_get((SELECT id FROM po))->'post'->>'topic' = 'other'
  AND jsonb_array_length(public.reading_posts_list('books')->'items') = 1 AND jsonb_array_length(public.reading_posts_list('other')->'items') = 2, 'an older app still reads them');

-- ---- recommendations ----
SELECT pg_temp.as_admin();
SELECT pg_temp.wait();
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_add('recommend', NULL, 'x')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_post_add('recommend', NULL, 'x', p_book_id => 902)$q$) = 'P0002'
  AND pg_temp.code($q$SELECT public.reading_post_add('recommend', NULL, 'x', p_edition_key => 'nothing')$q$) = '42501', 'one real book is needed');
CREATE TEMP TABLE rc AS SELECT (public.reading_post_add('recommend', NULL, 'ياخشى كىتاب', p_book_id => 901)->>'id')::uuid AS id;
SELECT pg_temp.check(public.reading_post_get((SELECT id FROM rc))->'post'->'recommendation' = '{"kind": "shop", "bookId": 901, "title": "دۇكان كىتابى", "author": "ئاپتور", "cover": null}'::jsonb, 'the shop book');
INSERT INTO public.reading_post_images (path, user_id, approved, width, height) VALUES ('p/11111111-2222-4333-8444-555555555555.jpg', pg_temp.uid(1), true, 10, 10);
INSERT INTO storage.objects (bucket_id, name) VALUES ('reading-post-images', 'p/11111111-2222-4333-8444-555555555555.jpg');
SELECT pg_temp.wait();
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_add('recommend', NULL, 'x', p_image_path => 'p/11111111-2222-4333-8444-555555555555.jpg')$q$) = '22023', 'a photo needs the name and the author');
CREATE TEMP TABLE ph AS SELECT (public.reading_post_add('recommend', NULL, 'يوق كىتاب', p_image_path => 'p/11111111-2222-4333-8444-555555555555.jpg', p_rec_title => ' كىتاب ', p_rec_author => 'يازغۇچى')->>'id')::uuid AS id;
SELECT pg_temp.check(public.reading_post_get((SELECT id FROM ph))->'post'->'recommendation' = '{"kind": "photo", "title": "كىتاب", "author": "يازغۇچى"}'::jsonb, 'the writer''s own words');
SELECT public.reading_post_edit((SELECT id FROM ph), 'recommend', NULL, 'يېڭىلاندى', NULL, NULL, true);
SELECT pg_temp.check((SELECT image_path IS NOT NULL AND body = 'يېڭىلاندى' FROM public.reading_posts WHERE id = (SELECT id FROM ph)), 'its photo stays');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_edit((SELECT id FROM ph), 'poem', NULL, 'x')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_post_edit((SELECT id FROM po), 'recommend', NULL, 'x')$q$) = '22023', 'a recommendation stays one');

-- ---- long text, any time ----
SELECT pg_temp.wait();
CREATE TEMP TABLE lg AS SELECT (public.reading_post_add('article', NULL, repeat('ئۇزۇن قۇر بۇ يەردە تۇرىدۇ.' || E'\n', 7000))->>'id')::uuid AS id;
SELECT pg_temp.check((SELECT char_length(body) > 150000 FROM public.reading_posts WHERE id = (SELECT id FROM lg)), 'a very long article');
SELECT pg_temp.check(pg_temp.code(format($q$SELECT public.reading_post_edit((SELECT id FROM po), 'poem', NULL, %L)$q$, repeat('a', 200001))) = '22023', 'the hidden ceiling');
SELECT pg_temp.check((SELECT char_length(x->>'body') = 800 AND (x->>'long')::boolean FROM jsonb_array_elements(public.reading_posts_list('article')->'items') x)
  AND char_length(public.reading_post_get((SELECT id FROM lg))->'post'->>'body') > 150000
  AND char_length(public.reading_thread((SELECT id FROM lg))->'post'->>'body') > 150000, 'short in lists, whole when opened');
CREATE TEMP TABLE lr AS SELECT (public.reading_reply_add((SELECT id FROM lg), repeat('ب', 3000))->>'id')::uuid AS id;
SELECT pg_temp.check((SELECT char_length(x->>'body') = 800 AND (x->>'long')::boolean FROM jsonb_array_elements(public.reading_thread((SELECT id FROM lg), p_short => true)->'replies') x)
  AND (SELECT char_length(x->>'body') = 3000 FROM jsonb_array_elements(public.reading_thread((SELECT id FROM lg))->'replies') x)
  AND char_length(public.reading_reply_get((SELECT id FROM lr))->'reply'->>'body') = 3000, 'a long answer');
UPDATE public.reading_posts SET created_at = created_at - interval '3 days' WHERE id = (SELECT id FROM lg);
SELECT pg_temp.check((public.reading_post_get((SELECT id FROM lg))->'post'->>'editable')::boolean AND pg_temp.code($q$SELECT public.reading_post_edit((SELECT id FROM lg), 'article', NULL, 'shorter now')$q$) = 'ok', 'edited days later');
SELECT pg_temp.check((public.reading_post_get((SELECT id FROM lg))->'post'->>'edited')::boolean, 'marked as edited');
SELECT pg_temp.as_user(2);
UPDATE public.reading_posts SET created_at = created_at - interval '1 day' WHERE id = (SELECT id FROM o);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_edit((SELECT id FROM o), 'books', NULL, 'late')$q$) = 'P0607', 'a member without long text keeps the 15 minutes');

-- ---- the word check ----
SELECT pg_temp.check(bool_and(private.reading_squeeze(w) = regexp_replace(w, '(.)\1{2,}', '\1', 'g')), 'the same as the pattern')
  FROM (SELECT (SELECT coalesce(string_agg(substr(E'aab بب\n.', 1 + (random() * 7)::integer, 1), ''), '') FROM generate_series(1, 400 + n * 7)) AS w FROM generate_series(1, 60) n) s;
SELECT pg_temp.check(private.reading_squeeze(repeat('x', 600) || 'yy' || repeat('z', 3)) = 'xyyz', 'long runs');
INSERT INTO public.reading_bad_words (word) VALUES ('yamansoz') ON CONFLICT DO NOTHING;
SELECT pg_temp.check(private.reading_has_bad_word(repeat('ياخشى سۆز ', 18000) || ' yaaaamansoz') AND NOT private.reading_has_bad_word(repeat('ا', 200000)), 'found at the end of a long text');

-- ---- drafts ----
SELECT pg_temp.as_admin();
SELECT public.reading_admin_feature_set('drafts', 'all');
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE d AS SELECT (public.reading_draft_save(NULL, 'verse', 'ماۋزۇ', 'see www.example.com', 'مەنبە')->>'id')::uuid AS id;
SELECT pg_temp.check(jsonb_array_length(public.reading_drafts_list()->'items') = 1 AND public.reading_draft_get((SELECT id FROM d))->'draft'->>'source' = 'مەنبە', 'kept, unchecked');
SELECT pg_temp.check((public.reading_draft_save((SELECT id FROM d), '', 'ماۋزۇ', 'again')->>'id')::uuid = (SELECT id FROM d) AND jsonb_array_length(public.reading_drafts_list()->'items') = 1, 'the same draft');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(NOT (public.reading_draft_get((SELECT id FROM d))->>'found')::boolean AND jsonb_array_length(public.reading_drafts_list()->'items') = 0, 'nobody else sees it');
SELECT public.reading_draft_delete((SELECT id FROM d));
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((public.reading_draft_get((SELECT id FROM d))->>'found')::boolean, 'nor deletes it');
INSERT INTO public.reading_drafts (user_id, body) SELECT pg_temp.uid(2), 'x' FROM generate_series(1, 99);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_draft_save(NULL, '', '', 'one more')$q$) = 'P0605', 'a hundred at most');
SELECT public.reading_draft_delete((SELECT id FROM d));
SELECT pg_temp.check(NOT (public.reading_draft_get((SELECT id FROM d))->>'found')::boolean, 'deleted');

-- ---- admin and grants ----
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_text('post', (SELECT id FROM lg))$q$) = '42501', 'the full text is for the shop');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_text('post', (SELECT id FROM lg))->>'text' = 'shorter now', 'read in full');
SELECT pg_temp.check(has_function_privilege('anon', 'public.reading_thread(uuid,timestamptz,uuid,integer,uuid,boolean)', 'execute')
  AND has_function_privilege('anon', 'public.reading_reply_get(uuid)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text)', 'execute')
  AND has_function_privilege('authenticated', 'public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text)', 'execute')
  AND has_function_privilege('authenticated', 'public.reading_draft_save(uuid,text,text,text,text,boolean,text,bigint,text,text)', 'execute')
  AND NOT has_function_privilege('authenticated', 'private.reading_post_text(text,integer)', 'execute')
  AND NOT has_table_privilege('authenticated', 'public.reading_drafts', 'select'), 'grants');
SELECT 'STAGE178B assertions: PASS';
ROLLBACK;
