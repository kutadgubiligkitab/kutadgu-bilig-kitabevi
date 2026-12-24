-- Stage 169 assertions on a throwaway database. Never production.
CREATE FUNCTION public.s_check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', what; END IF; END $$;
-- runs a statement that must fail with this SQLSTATE
CREATE FUNCTION public.s_fails(stmt text, code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> code THEN RAISE EXCEPTION 'FAIL % gave % (%), wanted %', stmt, SQLSTATE, SQLERRM, code; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL % did not fail', stmt;
END $$;
GRANT EXECUTE ON FUNCTION public.s_check(boolean, text), public.s_fails(text, text) TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

\set member1 '11111111-1111-4111-8111-111111111111'
\set member3 '33333333-3333-4333-8333-333333333333'
\set member4 '44444444-4444-4444-8444-444444444444'
\set as_m1 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"11111111-1111-4111-8111-111111111111"}'', false); SET ROLE authenticated;'
\set as_m3 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"33333333-3333-4333-8333-333333333333"}'', false); SET ROLE authenticated;'
\set as_m4 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"44444444-4444-4444-8444-444444444444"}'', false); SET ROLE authenticated;'
\set as_admin 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal2"}'', false); SET ROLE authenticated;'
\set as_guest 'RESET ROLE; SELECT set_config(''request.jwt.claims'', '''', false); SET ROLE anon;'
-- steps over the pauses between posts and replies
\set later 'RESET ROLE; UPDATE public.reading_posts SET created_at = created_at - interval ''1 minute''; UPDATE public.reading_post_replies SET created_at = created_at - interval ''1 minute''; UPDATE public.reading_comments SET created_at = created_at - interval ''1 minute'';'

:as_m1
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'مەزمۇن')$$, 'P0601');
SELECT public.reading_rules_accept('ئەزا بىر');
:as_m3
SELECT public.reading_rules_accept('ئۈچىنچى');
:as_m4
SELECT public.reading_rules_accept('تۆتىنچى');
:as_m1
SELECT public.reading_profile_get()->>'memberKey' AS k1 \gset
:as_m3
SELECT public.reading_profile_get()->>'memberKey' AS k3 \gset
:as_m4
SELECT public.reading_profile_get()->>'memberKey' AS k4 \gset

-- guests read, and can do nothing else; tables are closed to everyone
:as_guest
SELECT public.s_check(public.reading_posts_list() = '{"items": [], "more": false}'::jsonb, 'guest reads an empty forum');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'a', 'b')$$, '42501');
SELECT public.s_fails($$SELECT public.reading_follow_set(gen_random_uuid(), true)$$, '42501');
SELECT public.s_fails($$SELECT public.reading_notices_list()$$, '42501');
SELECT public.s_fails($$SELECT public.reading_sender_orphans()$$, '42501');
:as_m1
SELECT public.s_fails($$SELECT * FROM public.reading_posts$$, '42501');
SELECT public.s_fails($$SELECT * FROM public.reading_notices$$, '42501');
SELECT public.s_fails($$SELECT * FROM public.reading_follows$$, '42501');
SELECT public.s_fails($$SELECT private.reading_notify(NULL, NULL, 'follow', 'a', 'b', '{}'::jsonb, 'x')$$, '42501');
SELECT public.s_fails($$SELECT public.reading_admin_authors()$$, '42501');
SELECT public.s_fails($$SELECT public.reading_sender_claim()$$, '42501');
DO $$ BEGIN RAISE NOTICE 'PASS guests read only; no direct table access'; END $$;

-- posts: topic, lengths, links, words, book, pause
SELECT public.s_fails($$SELECT public.reading_post_add('news', 'تېما', 'مەزمۇن')$$, '22023');
SELECT public.s_fails($$SELECT public.reading_post_add('books', '  ', 'مەزمۇن')$$, '22023');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', '   ')$$, '22023');
SELECT public.s_fails(format('SELECT public.reading_post_add(%L, %L, %L)', 'books', 'تېما', repeat('ئ', 2001)), '22023');
SELECT public.s_fails(format('SELECT public.reading_post_add(%L, %L, %L)', 'books', repeat('ئ', 101), 'مەزمۇن'), '22023');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'كۆرۈڭ https://example.org/a')$$, 'P0606');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'WWW.Example.net')$$, 'P0606');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'kitab.com', 'مەزمۇن')$$, 'P0606');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'bu orospuluk')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'مەزمۇن', 'bk-2')$$, '42501');
SELECT (public.reading_post_add('history', '  بىرىنچى   تېما ', E'بىرىنچى قۇر\nئىككىنچى قۇر. 3.5 بەت', 'bk-1')->>'id') AS p1 \gset
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'يەنە')$$, 'P0604');
:as_guest
SELECT public.s_check((public.reading_posts_list()#>>'{items,0,title}') = 'بىرىنچى تېما' AND (public.reading_posts_list()#>>'{items,0,book,editionId}') = 'bk-1'
  AND (public.reading_posts_list()#>>'{items,0,book,title}') = 'Book 1' AND (public.reading_posts_list()#>>'{items,0,mine}') = 'false'
  AND (public.reading_posts_list()#>>'{items,0,replyCount}') = '0' AND NOT public.reading_posts_list()::text LIKE '%11111111-1111%', 'guest sees the post, never account ids');
SELECT public.s_check(jsonb_array_length(public.reading_posts_list('books')->'items') = 0 AND jsonb_array_length(public.reading_posts_list('history')->'items') = 1, 'topic filter');
SELECT public.s_check(jsonb_array_length(public.reading_posts_list(NULL, true)->'items') = 0, 'following filter is empty for a guest');
DO $$ BEGIN RAISE NOTICE 'PASS posting rules'; END $$;

-- follow
:as_m3
SELECT public.s_fails(format('SELECT public.reading_follow_set(%L, true)', :'k3'), 'P0002');
SELECT public.s_check(public.reading_follow_set(:'k1', true)->>'following' = 'true', 'follow');
SELECT public.reading_follow_set(:'k1', false);
SELECT public.reading_follow_set(:'k1', true);
SELECT public.s_check(jsonb_array_length(public.reading_posts_list(NULL, true)->'items') = 1, 'following filter');
SELECT public.s_check(jsonb_array_length(public.reading_my_following()->'members') = 1 AND public.reading_my_following()#>>'{members,0,name}' = 'ئەزا بىر', 'my following');
:as_m1
SELECT public.s_check(jsonb_array_length(public.reading_my_followers()) = 1 AND public.reading_my_followers()#>>'{0,name}' = 'ئۈچىنچى', 'my followers');
SELECT public.s_check(public.reading_notices_list()->>'unread' = '1' AND public.reading_notices_list()#>>'{items,0,kind}' = 'follow'
  AND public.reading_notices_list()#>>'{items,0,data,memberKey}' = :'k3', 'follow notice, once');
SELECT public.reading_notices_read();
SELECT public.s_check(public.reading_notices_list()->>'unread' = '0', 'read');

-- a new post of someone I follow, with a phone known
:as_m3
SELECT public.reading_push_register('ExponentPushToken[m3m3m3m3m3m3m3m3m3m3m3]', 'ios');
:later
:as_m1
SELECT (public.reading_post_add('books', 'ئىككىنچى تېما', 'مەزمۇن')->>'id') AS p2 \gset
:as_m3
SELECT public.s_check(public.reading_notices_list()#>>'{items,0,kind}' = 'follow_post' AND public.reading_notices_list()#>>'{items,0,data,postId}' = :'p2', 'follow post notice');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 1 FROM public.push_outbox WHERE kind = 'follow_post' AND user_id = :'member3' AND actor_id = :'member1'), 'queued for the phone');
SELECT public.s_check((SELECT string_agg(title, ',' ORDER BY created_at DESC) = 'ئىككىنچى تېما,بىرىنچى تېما' FROM public.reading_posts), 'newest first');
DO $$ BEGIN RAISE NOTICE 'PASS follow and notices'; END $$;

-- replies: to the post and to any reply, flat, with a quote
:later
:as_m3
SELECT (public.reading_reply_add(:'p1', 'بىرىنچى ئىنكاس')->>'id') AS r1 \gset
:as_m4
SELECT (public.reading_reply_add(:'p1', 'ئۈچىنچىگە جاۋاب', :'r1')->>'id') AS r2 \gset
SELECT public.s_fails(format('SELECT public.reading_reply_add(%L, %L)', :'p1', 'بەك تېز'), 'P0604');
:later
:as_m3
SELECT (public.reading_reply_add(:'p1', 'جاۋابقا جاۋاب', :'r2')->>'id') AS r3 \gset
SELECT public.s_fails(format('SELECT public.reading_reply_add(%L, %L)', :'p2', repeat('ئ', 2001)), '22023');
SELECT public.s_fails(format('SELECT public.reading_reply_add(%L, %L, %L)', :'p2', 'باشقا تېمىنىڭ ئىنكاسى', :'r1'), 'P0002');
:as_guest
SELECT public.s_check(jsonb_array_length(public.reading_post_get(:'p1')->'replies') = 3
  AND public.reading_post_get(:'p1')#>>'{replies,0,quote}' IS NULL
  AND public.reading_post_get(:'p1')#>>'{replies,1,quote,name}' = 'ئۈچىنچى'
  AND public.reading_post_get(:'p1')#>>'{replies,2,quote,id}' = :'r2', 'flat list with quotes');
SELECT public.s_check((SELECT bool_and(i->>'replyCount' = CASE WHEN i->>'id' = :'p1' THEN '3' ELSE '0' END) FROM jsonb_array_elements(public.reading_posts_list()->'items') i), 'reply counts');
SELECT public.s_check(public.reading_posts_list()#>>'{items,0,id}' = :'p2', 'a reply does not move a post up');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 2 FROM public.reading_notices WHERE user_id = :'member1' AND kind = 'post_reply' AND actor_id = :'member3'), 'the writer hears of replies');
SELECT public.s_check((SELECT count(*) = 1 FROM public.reading_notices WHERE user_id = :'member3' AND kind = 'post_reply' AND data->>'replyId' = :'r2'), 'so does the one answered');
SELECT public.s_check((SELECT count(*) = 1 FROM public.reading_notices WHERE user_id = :'member1' AND data->>'replyId' = :'r2'), 'once each');

-- edit within 15 minutes, delete any time
:as_m3
SELECT public.s_check(public.reading_reply_edit(:'r1', 'تەھرىرلەنگەن ئىنكاس')->>'result' = 'ok', 'edit own reply');
SELECT public.s_fails(format('SELECT public.reading_reply_edit(%L, %L)', :'r2', 'باشقىلارنىڭ'), 'P0002');
SELECT public.s_fails(format('SELECT public.reading_reply_edit(%L, %L)', :'r1', 'see http://x.com'), 'P0606');
SELECT public.s_fails(format('SELECT public.reading_post_edit(%L, %L, %L, %L)', :'p1', 'books', 'a', 'b'), 'P0002');
:as_m1
SELECT public.s_check(public.reading_post_edit(:'p2', 'other', 'يېڭى ماۋزۇ', 'يېڭى مەزمۇن')->>'result' = 'ok', 'edit own post');
:as_guest
SELECT public.s_check(public.reading_post_get(:'p2')#>>'{post,edited}' = 'true' AND public.reading_post_get(:'p1')#>>'{replies,0,edited}' = 'true', 'marked as edited');
RESET ROLE; UPDATE public.reading_posts SET created_at = created_at - interval '16 minutes' WHERE id = :'p2';
UPDATE public.reading_post_replies SET created_at = created_at - interval '16 minutes' WHERE id = :'r1';
:as_m1
SELECT public.s_fails(format('SELECT public.reading_post_edit(%L, %L, %L, %L)', :'p2', 'other', 'a', 'b'), 'P0607');
SELECT public.s_check(public.reading_post_get(:'p2')#>>'{post,editable}' = 'false', 'no longer editable');
:as_m3
SELECT public.s_fails(format('SELECT public.reading_reply_edit(%L, %L)', :'r1', 'كېچىكتى'), 'P0607');
SELECT public.s_check(public.reading_reply_delete(:'r2')->>'result' = 'not_found', 'not my reply');
SELECT public.s_check(public.reading_reply_delete(:'r1')->>'result' = 'deleted', 'delete old reply');
SELECT public.s_check(public.reading_post_get(:'p1')#>>'{replies,0,quote,deleted}' = 'true', 'quote of a deleted reply');
DO $$ BEGIN RAISE NOTICE 'PASS replies, quotes, edit and delete'; END $$;

-- member pages and who may see the lists
:as_m1
SELECT public.reading_like_set('bk-1', true);
SELECT public.reading_progress_save('bk-1', 3, 10, ARRAY[1,2,3]);
SELECT public.s_fails(format('SELECT public.reading_profile_save(%L, %L)', 'ئەزا بىر', repeat('ئ', 161)), '22023');
SELECT public.s_fails($$SELECT public.reading_profile_save('ئەزا بىر', 'www.site.org')$$, 'P0606');
SELECT public.s_fails($$SELECT public.reading_profile_save('my-site.com', '')$$, 'P0606');
SELECT public.s_check(char_length(public.reading_profile_save('ئەزا بىر', repeat('ئ', 160))->>'bio') = 160, '160 character bio');
SELECT public.s_check(public.reading_profile_get()->>'visibility' = 'everyone', 'everyone by default');
:as_guest
SELECT public.s_check(public.reading_member_page(:'k1')->>'found' = 'true' AND jsonb_array_length(public.reading_member_page(:'k1')->'reading') = 1
  AND jsonb_array_length(public.reading_member_page(:'k1')->'liked') = 1 AND jsonb_array_length(public.reading_member_posts(:'k1')->'items') = 2, 'a public page');
SELECT public.s_check(NOT public.reading_member_page(:'k1') ? 'stats' AND NOT public.reading_member_page(:'k1')::text ~* 'count', 'no numbers on a member page');
:as_m1
SELECT public.reading_visibility_set('followers');
:as_guest
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'false' AND jsonb_array_length(public.reading_member_page(:'k1')->'reading') = 0
  AND jsonb_array_length(public.reading_member_page(:'k1')->'liked') = 0 AND jsonb_array_length(public.reading_member_posts(:'k1')->'items') = 2, 'followers only hides lists, not posts');
:as_m4
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'false', 'not a follower');
:as_m3
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'true' AND public.reading_member_page(:'k1')->>'following' = 'true', 'a follower sees them');
:as_m1
SELECT public.reading_visibility_set('me');
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'true' AND public.reading_member_page(:'k1')->>'mine' = 'true', 'my own lists');
:as_m3
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'false', 'only me');
:as_m1
SELECT public.s_check(public.reading_privacy_set(false)->>'visibility' = 'everyone', 'the phase 2 switch still works: off');
SELECT public.s_check(public.reading_privacy_set(true)->>'visibility' = 'me', 'the phase 2 switch still works: on');
SELECT public.s_check(public.reading_visibility_set('everyone')->>'hideReading' = 'false', 'and follows the new setting');
RESET ROLE; UPDATE public.reading_member_profiles SET list_visibility = NULL, hide_reading = true WHERE user_id = :'member1';
:as_guest
SELECT public.s_check(public.reading_member_page(:'k1')->>'listsVisible' = 'false', 'a member who hid before stays hidden');
RESET ROLE; UPDATE public.reading_member_profiles SET hide_reading = false WHERE user_id = :'member1';
DO $$ BEGIN RAISE NOTICE 'PASS member pages and privacy'; END $$;

-- switches
:as_m4
SELECT public.s_check(public.reading_notify_settings_get()->>'follow' = 'true' AND public.reading_notify_settings_get()->>'postReply' = 'true', 'all on by default');
SELECT public.s_check(public.reading_notify_settings_set('{"follow": false}')->>'follow' = 'false' AND public.reading_notify_settings_get()->>'followPost' = 'true', 'one switch');
:as_m3
SELECT public.reading_follow_set(:'k4', true);
:as_m4
SELECT public.s_check((SELECT count(*) = 0 FROM jsonb_array_elements(public.reading_notices_list()->'items') i WHERE i->>'kind' = 'follow'), 'switched off');

-- blocking: both ways, everywhere, quietly
:later
:as_m3
SELECT (public.reading_comment_add('bk-1', 'ئۈچىنچىنىڭ كىتاب ئىنكاسى')->>'id') AS c3 \gset
:later
:as_m1
SELECT (public.reading_comment_add('bk-1', 'بىرىنچىنىڭ كىتاب ئىنكاسى')->>'id') AS c1 \gset
:later
:as_m3
SELECT (public.reading_reply_add(:'p1', 'توسۇلۇشتىن بۇرۇنقى ئىنكاس')->>'id') AS r4 \gset
:as_m1
SELECT public.reading_follow_set(:'k3', true);
SELECT public.s_fails(format('SELECT public.reading_block_member(%L)', :'k1'), 'P0611');
SELECT public.s_check(public.reading_block_member(:'k3')->>'result' = 'blocked', 'block a member');
SELECT public.s_check(jsonb_array_length(public.reading_post_get(:'p1')->'replies') = 1, 'blocked replies are gone for me');
SELECT public.s_check(public.reading_member_page(:'k3')->>'found' = 'false' AND jsonb_array_length(public.reading_member_posts(:'k3')->'items') = 0, 'their page is gone for me');
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('bk-1')->'items') = 1, 'their book comment is gone for me');
SELECT public.s_check(jsonb_array_length(public.reading_my_followers()) = 0 AND jsonb_array_length(public.reading_my_following()->'members') = 0, 'follows removed both ways');
SELECT public.s_check(jsonb_array_length(public.reading_my_blocks()) = 1, 'listed to unblock');
SELECT public.s_check((SELECT count(*) = 0 FROM jsonb_array_elements(public.reading_notices_list()->'items') i WHERE i->>'kind' = 'follow' OR i->>'body' LIKE 'ئۈچىنچى%'), 'their notices are hidden');
:as_m3
SELECT public.s_check(jsonb_array_length(public.reading_posts_list()->'items') = 0, 'my posts are gone for the blocked');
SELECT public.s_check(public.reading_post_get(:'p1')->>'found' = 'false' AND public.reading_member_page(:'k1')->>'found' = 'false', 'and my page');
SELECT public.s_fails(format('SELECT public.reading_reply_add(%L, %L)', :'p1', 'مەن يەنە كەلدىم'), 'P0002');
SELECT public.s_fails(format('SELECT public.reading_follow_set(%L, true)', :'k1'), 'P0002');
SELECT public.s_fails(format('SELECT public.reading_comment_add(%L, %L, %L)', 'bk-1', 'جاۋاب', :'c1'), 'P0002');
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('bk-1')->'items') = 1 AND jsonb_array_length(public.reading_my_blocks()) = 0, 'not told, only not shown');
:as_m4
SELECT public.s_check(jsonb_array_length(public.reading_post_get(:'p1')->'replies') = 3, 'others see everything');
SELECT (public.reading_reply_add(:'p1', 'توسۇلغانغا جاۋاب', :'r4')->>'id') AS r5 \gset
:as_m1
SELECT public.s_check((SELECT bool_and(coalesce(x->'quote'->>'deleted', 'false') = 'true') FROM jsonb_array_elements(public.reading_post_get(:'p1')->'replies') x WHERE x->>'id' = :'r5'), 'no quote of a blocked member');
:as_m3
SELECT public.s_check(public.reading_post_get(:'p1')->>'found' = 'false', 'still hidden');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 0 FROM public.reading_follows WHERE (follower_id = :'member1' AND followed_id = :'member3') OR (follower_id = :'member3' AND followed_id = :'member1')), 'no follow left');
SELECT public.s_check((SELECT count(*) = 1 FROM public.reading_reports WHERE reason = 'blocked' AND target_type = 'member'), 'the shop hears of it');
-- a message that was waiting from the blocked member is not sent
INSERT INTO public.push_tokens (token, user_id, platform) VALUES ('ExponentPushToken[m1m1m1m1m1m1m1m1m1m1m1]', :'member1', 'ios');
INSERT INTO public.push_outbox (kind, user_id, actor_id, title, body, dedupe_key) VALUES ('follow', :'member1', :'member3', 't', 'b', 'blocked-waiting');
SET ROLE service_role;
SELECT public.s_check((SELECT count(*) = 0 FROM jsonb_array_elements(public.reading_sender_claim()->'messages') m WHERE m->>'token' LIKE '%m1m1%' AND m->>'title' = 't'), 'not sent after a block');
RESET ROLE;
:as_m1
SELECT public.reading_unblock((public.reading_my_blocks()#>>'{0,id}')::uuid);
SELECT public.s_check(public.reading_member_page(:'k3')->>'found' = 'true', 'unblocked');
DO $$ BEGIN RAISE NOTICE 'PASS blocking'; END $$;

-- reports and the admin
:as_m4
SELECT public.s_fails(format('SELECT public.reading_report(%L, %L, %L)', 'post', :'p1', 'nonsense'), '22023');
SELECT public.s_fails(format('SELECT public.reading_report(%L, %L, %L)', 'thing', :'p1', 'spam'), '22023');
SELECT public.s_check(public.reading_report('post', :'p1', 'spam')->>'result' = 'created' AND public.reading_report('post', :'p1', 'spam')->>'result' = 'duplicate', 'report a post once');
SELECT public.s_check(public.reading_report('reply', :'r4', 'abuse')->>'result' = 'created', 'report a reply');
SELECT public.s_check(public.reading_report('member', :'k1', 'other')->>'result' = 'created', 'report a member');
SELECT public.s_fails(format('SELECT public.reading_report(%L, %L, %L)', 'member', :'k4', 'spam'), 'P0611');
SELECT public.s_fails($$SELECT public.reading_admin_reports()$$, '42501');
:as_admin
SELECT public.s_check((public.reading_admin_community_counts()->>'openReports')::int = 4, 'four open reports');
SELECT public.s_check(jsonb_array_length(public.reading_admin_reports()) = 4, 'listed together');
SELECT (SELECT i->>'id' FROM jsonb_array_elements(public.reading_admin_reports()) i WHERE i->>'kind' = 'post') AS rp \gset
SELECT (SELECT i->>'id' FROM jsonb_array_elements(public.reading_admin_reports()) i WHERE i->>'kind' = 'reply') AS rr \gset
SELECT (SELECT i->>'id' FROM jsonb_array_elements(public.reading_admin_reports()) i WHERE i->>'kind' = 'member' AND i->>'reason' = 'other') AS rm \gset
SELECT public.s_check(public.reading_admin_resolve_report(:'rm', 'clear_bio')->>'result' = 'bio_cleared', 'clear a bio');
SELECT public.s_fails(format('SELECT public.reading_admin_resolve_report(%L, %L)', :'rp', 'clear_bio'), '22023');
SELECT public.s_check(public.reading_admin_resolve_report(:'rp', 'remove')->>'result' = 'removed', 'remove a post');
SELECT public.s_check(public.reading_post_get(:'p1')->>'found' = 'false', 'post is hidden');
SELECT public.s_check(public.reading_admin_resolve_report(:'rr', 'ban')->>'result' = 'banned', 'stop a member');
SELECT public.s_check(public.reading_admin_resolve_report(:'rr', 'ban')->>'result' = 'stale', 'once');
SELECT public.s_check(public.reading_admin_resolve_report(:'rm', 'dismiss')->>'result' = 'dismissed', 'dismiss');
:later
:as_m3
SELECT public.s_fails($$SELECT public.reading_post_add('books', 'تېما', 'مەزمۇن')$$, 'P0602');
SELECT public.s_fails(format('SELECT public.reading_reply_add(%L, %L)', :'p2', 'جاۋاب'), 'P0602');
SELECT public.s_fails($$SELECT public.reading_comment_add('bk-1', 'ئىنكاس')$$, 'P0602');
DO $$ BEGIN RAISE NOTICE 'PASS reports and admin'; END $$;

-- photos: only my own folder, cleaned up once nothing points at them
:as_m1
SELECT public.reading_my_member_key()::text AS mine \gset
SELECT public.s_check(public.reading_avatar_upload_ok(:'mine' || '/abcdefgh.jpg') AND NOT public.reading_avatar_upload_ok(:'k4' || '/abcdefgh.jpg')
  AND NOT public.reading_avatar_upload_ok(:'mine' || '/../x.jpg') AND NOT public.reading_avatar_upload_ok(:'mine' || '/abcdefgh.png'), 'upload paths');
INSERT INTO storage.objects (bucket_id, name) VALUES ('reading-avatars', :'mine' || '/abcdefgh.jpg'), ('reading-avatars', :'mine' || '/ijklmnop.jpg');
SELECT public.s_fails(format('INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L)', 'reading-avatars', :'k4' || '/abcdefgh.jpg'), '42501');
SELECT public.s_fails($$INSERT INTO storage.objects (bucket_id, name) VALUES ('reading-avatars', 'authors/abcdefgh.jpg')$$, '42501');
SELECT public.s_fails(format('SELECT public.reading_photo_set(%L)', :'k4' || '/abcdefgh.jpg'), 'P0002');
SELECT public.s_check(public.reading_photo_set(:'mine' || '/abcdefgh.jpg')->>'photo' = :'mine' || '/abcdefgh.jpg', 'photo set');
:as_guest
SELECT public.s_check(public.reading_member_page(:'k1')#>>'{person,photo}' = :'mine' || '/abcdefgh.jpg', 'photo shown');
:as_admin
INSERT INTO storage.objects (bucket_id, name) VALUES ('reading-avatars', 'authors/abcdefgh.jpg');
RESET ROLE;
UPDATE storage.objects SET created_at = now() - interval '1 hour';
SET ROLE service_role;
SELECT public.s_check(jsonb_array_length(public.reading_sender_orphans()) = 2, 'the unused upload and the unsaved author photo');
RESET ROLE;
:as_m1
SELECT public.s_check(public.reading_photo_set('')->>'photo' IS NULL, 'photo removed');
RESET ROLE;
SET ROLE service_role;
SELECT public.s_check(jsonb_array_length(public.reading_sender_orphans()) = 3, 'removed photo is cleaned up too');
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'PASS photos'; END $$;

-- authors
:as_guest
SELECT public.s_check(public.reading_edition_authors('bk-1')#>>'{0,name}' = 'زوردۇن سابىر', 'authors of a free book');
SELECT public.s_check(jsonb_array_length(public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000001')->'free') = 1
  AND jsonb_array_length(public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000001')->'store') = 1, 'free and store books');
SELECT public.s_check(jsonb_array_length(public.reading_authors_search('سابىر')) = 2, 'two spellings found');
SELECT public.s_check(jsonb_array_length(public.reading_authors_search('نامەلۇم')) = 0 AND public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000009')->>'found' = 'false', 'a placeholder is nobody');
:as_m4
SELECT public.reading_author_follow_set('aaaaaaaa-0000-4000-8000-000000000002', true);
:as_admin
SELECT public.s_check(jsonb_array_length(public.reading_admin_authors()) = 3, 'admin list');
SELECT public.s_fails($$SELECT public.reading_admin_author_save('aaaaaaaa-0000-4000-8000-000000000001', 'x', 'evil/path.jpg')$$, '22023');
SELECT public.reading_admin_author_save('aaaaaaaa-0000-4000-8000-000000000002', 'يازغۇچى', 'authors/abcdefgh.jpg');
SELECT public.s_fails($$SELECT public.reading_admin_author_merge('aaaaaaaa-0000-4000-8000-000000000001', ARRAY['aaaaaaaa-0000-4000-8000-000000000001']::uuid[])$$, '22023');
SELECT public.s_check(public.reading_admin_author_merge('aaaaaaaa-0000-4000-8000-000000000001', ARRAY['aaaaaaaa-0000-4000-8000-000000000002']::uuid[])->>'merged' = '1', 'merge');
SELECT public.s_fails($$SELECT public.reading_admin_author_merge('aaaaaaaa-0000-4000-8000-000000000002', ARRAY['aaaaaaaa-0000-4000-8000-000000000003']::uuid[])$$, 'P0608');
SELECT public.s_check(jsonb_array_length(public.reading_admin_authors()) = 2, 'one line per author');
:as_guest
SELECT public.s_check(public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000002')->>'id' = 'aaaaaaaa-0000-4000-8000-000000000001'
  AND public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000002')->>'bio' = 'يازغۇچى'
  AND jsonb_array_length(public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000001')->'store') = 2, 'merged page has both books and the biography');
SELECT public.s_check(jsonb_array_length(public.reading_authors_search('سابىر')) = 1, 'one author in search');
:as_m4
SELECT public.s_check(public.reading_author_page('aaaaaaaa-0000-4000-8000-000000000001')->>'following' = 'true', 'the follow moved with the merge');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 4 FROM public.catalog_identities) AND (SELECT count(*) = 4 FROM public.book_credits)
  AND (SELECT author = 'Author 2' AND price = 20 AND stock = 20 FROM public.books WHERE id = 2), 'the catalog and the books are untouched');
-- the books already out are not news; a new one is, once, to the followers
SELECT private.reading_social_tick();
SELECT public.s_check((SELECT count(*) = 0 FROM public.reading_notices WHERE kind = 'author_book'), 'nothing for old books');
UPDATE public.reading_editions SET status = 'published', published_at = now() - interval '10 minutes' WHERE edition_key = 'bk-2';
SELECT private.reading_social_tick();
SELECT private.reading_social_tick();
SELECT public.s_check((SELECT count(*) = 1 FROM public.reading_notices WHERE kind = 'author_book' AND user_id = :'member4' AND data->>'editionId' = 'bk-2'), 'new book of a followed author, once');
:as_admin
SELECT public.s_check(public.reading_admin_author_unmerge('aaaaaaaa-0000-4000-8000-000000000002')->>'result' = 'ok', 'unmerge');
SELECT public.s_check(jsonb_array_length(public.reading_admin_authors()) = 3, 'back to three');
DO $$ BEGIN RAISE NOTICE 'PASS authors'; END $$;

-- a deleted account takes its forum rows along
RESET ROLE;
DELETE FROM public.profiles WHERE id = :'member3';
DELETE FROM auth.users WHERE id = :'member3';
SELECT public.s_check((SELECT count(*) = 0 FROM public.reading_post_replies WHERE user_id = :'member3') AND (SELECT count(*) = 0 FROM public.reading_notices WHERE user_id = :'member3' OR actor_id = :'member3')
  AND (SELECT count(*) = 0 FROM public.reading_follows WHERE follower_id = :'member3' OR followed_id = :'member3'), 'account deletion');
-- the minute job wakes the sender when a file is waiting to be removed
TRUNCATE net.t_calls;
UPDATE public.push_outbox SET status = 'sent', done_at = now();
DELETE FROM public.push_tickets;
SELECT private.reading_push_tick();
SELECT public.s_check((SELECT count(*) = 1 FROM net.t_calls), 'sender woken for files');
DO $$ BEGIN RAISE NOTICE 'PASS account deletion and minute job'; END $$;
CREATE TABLE public.s_done AS SELECT 1 AS ok;
