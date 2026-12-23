-- Stage 168 assertions on a throwaway database. Never production.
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
\set admin '22222222-2222-4222-8222-222222222222'
\set member3 '33333333-3333-4333-8333-333333333333'
\set member4 '44444444-4444-4444-8444-444444444444'
\set as_m1 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"11111111-1111-4111-8111-111111111111"}'', false); SET ROLE authenticated;'
\set as_m3 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"33333333-3333-4333-8333-333333333333"}'', false); SET ROLE authenticated;'
\set as_m4 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"44444444-4444-4444-8444-444444444444"}'', false); SET ROLE authenticated;'
\set as_admin 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal2"}'', false); SET ROLE authenticated;'
\set as_guest 'RESET ROLE; SELECT set_config(''request.jwt.claims'', '''', false); SET ROLE anon;'
-- the 15 second gap between comments, stepped over
\set later 'RESET ROLE; UPDATE public.reading_comments SET created_at = created_at - interval ''1 minute'';'

-- guests read, and can do nothing else
:as_guest
SELECT public.s_check(public.reading_comments_list('dg-open') = '{"items": [], "more": false}'::jsonb, 'guest reads an empty list');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'salam')$$, '42501');
SELECT public.s_fails($$SELECT public.reading_like_set('dg-open', true)$$, '42501');
SELECT public.s_fails($$SELECT public.reading_sender_claim()$$, '42501');
:as_m1
SELECT public.s_fails($$SELECT * FROM public.reading_comments$$, '42501');
SELECT public.s_fails($$INSERT INTO public.reading_likes (user_id, edition_key) VALUES ('11111111-1111-4111-8111-111111111111', 'dg-open')$$, '42501');
SELECT public.s_fails($$SELECT public.reading_sender_claim()$$, '42501');
DO $$ BEGIN RAISE NOTICE 'PASS guests read only; no direct table access'; END $$;

-- rules, names and the word filter
SELECT public.s_check(public.reading_profile_get()->>'suggestedName' = 'ئەزا بىر' AND public.reading_profile_get()->>'rulesAccepted' = 'false', 'suggested name');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'salam')$$, 'P0601');
SELECT public.s_fails($$SELECT public.reading_rules_accept('a')$$, '22023');
SELECT public.s_fails($$SELECT public.reading_rules_accept('a@b.com')$$, '22023');
SELECT public.s_fails($$SELECT public.reading_rules_accept('Mr Fuck')$$, 'P0603');
SELECT public.s_check(public.reading_rules_accept('  Bir   Ezа ')->>'rulesAccepted' = 'true', 'rules accepted');
:as_m3
SELECT public.s_check(public.reading_profile_get()->>'suggestedName' = '', 'an e-mail address is never offered as a name');
SELECT public.reading_rules_accept('ئۈچىنچى');
:as_m1
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'you FUUUCKING thing')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'SİKTİR git')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'bu orospuluk')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'what a sh​it')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-hidden', 'salam')$$, '42501');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', '   ')$$, '22023');
SELECT (public.reading_comment_add('dg-open', 'A classic assignment; sikke, Dickens, ئەسەر ناھايىتى ياخشى')->>'id') AS c1 \gset
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'again at once')$$, 'P0604');
DO $$ BEGIN RAISE NOTICE 'PASS rules, names, word filter and the pause between comments'; END $$;

-- replies: one level, and a message to the person answered
:as_m3
SELECT (public.reading_comment_add('dg-open', 'first reply', :'c1')->>'id') AS r1 \gset
:later
:as_m1
SELECT (public.reading_comment_add('dg-open', 'own answer under mine', :'r1')->>'id') AS r2 \gset
RESET ROLE;
SELECT public.s_check((SELECT parent_id = :'c1' FROM public.reading_comments WHERE id = :'r2'), 'a reply to a reply stays one level deep');
SELECT public.s_check((SELECT count(*) = 2 FROM public.push_outbox WHERE kind = 'reply'), 'two reply messages');
SELECT public.s_check((SELECT count(*) = 1 FROM public.push_outbox WHERE kind = 'reply' AND user_id = :'member1') AND (SELECT count(*) = 1 FROM public.push_outbox WHERE kind = 'reply' AND user_id = :'member3'), 'each to the one answered');
:later
:as_m1
SELECT public.reading_comment_add('dg-open', 'a note under my own comment', :'c1');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 2 FROM public.push_outbox WHERE kind = 'reply'), 'no message for answering yourself');
:as_guest
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')->'items') = 1
  AND jsonb_array_length(public.reading_comments_list('dg-open')#>'{items,0,replies}') = 3
  AND public.reading_comments_list('dg-open')#>>'{items,0,mine}' = 'false'
  AND NOT public.reading_comments_list('dg-open')::text LIKE '%11111111-1111%', 'guest sees names, not account ids');
DO $$ BEGIN RAISE NOTICE 'PASS replies and reply messages'; END $$;

-- report and block
:as_m1
SELECT public.s_fails(format('SELECT public.reading_comment_report(%L, %L)', :'c1', 'spam'), 'P0611');
SELECT public.s_fails(format('SELECT public.reading_comment_report(%L, %L)', :'r1', 'nonsense'), '22023');
SELECT public.s_check(public.reading_comment_report(:'r1', 'abuse')->>'result' = 'created' AND public.reading_comment_report(:'r1', 'abuse')->>'result' = 'duplicate', 'report once');
:as_m4
SELECT public.reading_rules_accept('تۆتىنچى');
SELECT public.s_check(public.reading_comment_block(:'r1')->>'result' = 'blocked', 'block');
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')#>'{items,0,replies}') = 2, 'blocked writer is gone for the blocker');
SELECT public.s_check(jsonb_array_length(public.reading_my_blocks()) = 1, 'block is listed');
:as_guest
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')#>'{items,0,replies}') = 3, 'others still see them');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 2 FROM public.reading_comment_reports) AND (SELECT count(*) = 1 FROM public.reading_comment_reports WHERE reason = 'blocked'), 'blocking tells the shop');
:as_m4
SELECT public.reading_unblock((public.reading_my_blocks()#>>'{0,id}')::uuid);
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')#>'{items,0,replies}') = 3, 'unblocked');
DO $$ BEGIN RAISE NOTICE 'PASS report and block'; END $$;

-- admin
SELECT public.s_fails($$SELECT public.reading_admin_reports()$$, '42501');
RESET ROLE; SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal1"}', false); SET ROLE authenticated;
SELECT public.s_fails($$SELECT public.reading_admin_reports()$$, '42501');
:as_admin
SELECT public.s_check((public.reading_admin_community_counts()->>'openReports')::int = 2 AND jsonb_array_length(public.reading_admin_reports()) = 2, 'two open reports');
SELECT (public.reading_admin_reports()#>>'{0,id}') AS rep \gset
SELECT public.s_check(public.reading_admin_resolve_report(:'rep', 'ban')->>'result' = 'banned', 'ban');
SELECT public.s_check(public.reading_admin_resolve_report(:'rep', 'ban')->>'result' = 'stale', 'once only');
SELECT public.s_check((public.reading_admin_community_counts()->>'openReports')::int = 0, 'reports of the same comment close together');
SELECT public.s_check(jsonb_array_length(public.reading_admin_bans()) = 1, 'ban listed');
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')#>'{items,0,replies}') = 2, 'the comment is hidden');
:later
:as_m3
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'let me in')$$, 'P0602');
:as_admin
SELECT public.reading_admin_unban(:'member3');
:as_m3
SELECT (public.reading_comment_add('dg-open', 'back again')->>'id') AS c3 \gset
:as_m1
SELECT public.reading_comment_report(:'c3', 'spam');
:as_admin
SELECT public.s_check(public.reading_admin_resolve_report((public.reading_admin_reports()#>>'{0,id}')::uuid, 'dismiss')->>'result' = 'dismissed', 'dismiss keeps the comment');
SELECT public.s_check(jsonb_array_length(public.reading_comments_list('dg-open')->'items') = 2, 'both comments still shown');
SELECT public.s_check((public.reading_admin_word_add('Badword, another one' || chr(10) || 'ئەسكى*')->>'added')::int = 3, 'admin adds words');
:later
:as_m1
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'this is another, one!')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_comment_add('dg-open', 'ئەسكىلەر')$$, 'P0603');
SELECT public.s_fails($$SELECT public.reading_admin_word_add('x1')$$, '42501');
DO $$ BEGIN RAISE NOTICE 'PASS admin reports, bans and word list'; END $$;

-- delete own only; replies go with the comment
SELECT public.s_check(public.reading_comment_delete(:'c3')->>'result' = 'not_found', 'not another member''s comment');
SELECT public.s_check(public.reading_comment_delete(:'c1')->>'result' = 'deleted', 'own comment');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 1 FROM public.reading_comments), 'replies went with it');
SELECT public.s_check((SELECT count(*) = 3 FROM public.reading_comment_reports), 'reports keep their copy');
DO $$ BEGIN RAISE NOTICE 'PASS delete own comment'; END $$;

-- likes, bookmarks, progress, my page, profile
:as_m1
SELECT public.reading_like_set('dg-open', true); SELECT public.reading_like_set('dg-open', true);
SELECT public.reading_bookmark_set('dg-open', 'p3', 3, true);
SELECT public.s_check(public.reading_book_state('dg-open')->>'liked' = 'true' AND public.reading_book_state('dg-open')#>>'{bookmarks,0,pageId}' = 'p3', 'state');
SELECT public.reading_bookmark_set('dg-open', 'p3', 3, false);
SELECT public.s_check(jsonb_array_length(public.reading_book_state('dg-open')->'bookmarks') = 0, 'bookmark removed');
SELECT public.reading_progress_save('dg-open', 10, 10, ARRAY[10]);
SELECT public.s_check(public.reading_my_page()#>>'{stats,booksRead}' = '0', 'jumping to the last page is not reading the book');
SELECT public.reading_progress_save('dg-open', 7, 10, ARRAY[1,2,3,4,5,6,7,7,99]);
SELECT public.s_check(public.reading_my_page()#>>'{stats,booksRead}' = '1' AND public.reading_my_page()#>>'{stats,pagesRead}' = '8'
  AND public.reading_my_page()#>>'{stats,booksThisMonth}' = '1' AND jsonb_array_length(public.reading_my_page()->'reading') = 0, '8 of 10 with the last page counts');
SELECT public.s_check(public.reading_my_page()->'liked' = '["dg-open"]'::jsonb, 'liked');
SELECT public.s_check(public.reading_profile_save('يېڭى ئىسىم', 'كىتاب دوستۇم')->>'bio' = 'كىتاب دوستۇم', 'profile saved');
SELECT public.s_fails($$SELECT public.reading_profile_save('ياخشى', 'shit')$$, 'P0603');
SELECT public.s_check(public.reading_privacy_set(true)->>'hideReading' = 'true', 'privacy');
:as_m3
SELECT public.s_check(public.reading_my_page()#>>'{stats,pagesRead}' = '0' AND public.reading_book_state('dg-open')->>'liked' = 'false', 'each member sees only their own');
DO $$ BEGIN RAISE NOTICE 'PASS likes, bookmarks, progress and my page'; END $$;

-- daily quote
:as_guest
SELECT public.s_check(public.reading_daily_quote() IS NULL, 'no quotes, no card');
:as_admin
SELECT public.reading_admin_quote_save(NULL, 'one', 'a'); SELECT public.reading_admin_quote_save(NULL, 'two', 'b'); SELECT public.reading_admin_quote_save(NULL, 'three', '');
SELECT public.s_check(public.reading_daily_quote(DATE '2026-01-01')->>'body' = 'one' AND public.reading_daily_quote(DATE '2026-01-02')->>'body' = 'two'
  AND public.reading_daily_quote(DATE '2026-01-03')->>'body' = 'three' AND public.reading_daily_quote(DATE '2026-01-04')->>'body' = 'one'
  AND public.reading_daily_quote(DATE '2025-12-31')->>'body' = 'three', 'one a day, going round');
:as_guest
SELECT public.s_check(public.reading_daily_quote(DATE '2026-01-02') = public.reading_daily_quote(), 'only the admin can ask for another day');
:as_admin
SELECT public.reading_admin_quote_save((public.reading_admin_quotes()#>>'{items,0,id}')::bigint, 'three!', 'c');
SELECT public.reading_admin_quote_delete((public.reading_admin_quotes()#>>'{items,0,id}')::bigint);
SELECT public.s_check(jsonb_array_length(public.reading_admin_quotes()->'items') = 2, 'edit and delete');
DO $$ BEGIN RAISE NOTICE 'PASS daily quote'; END $$;

-- push tokens, settings, sender
RESET ROLE; DELETE FROM public.push_outbox;
:as_m1
SELECT public.s_fails($$SELECT public.reading_push_register('not-a-token', 'ios')$$, '22023');
SELECT public.reading_push_register('ExponentPushToken[one]', 'ios');
SELECT public.s_check(public.reading_push_settings_get() = '{"newBook": true, "reply": true, "order": true}'::jsonb, 'all on at first');
:as_m3
SELECT public.reading_push_register('ExponentPushToken[three]', 'ios');
SELECT public.reading_push_settings_set(false, true, true);
:as_admin
RESET ROLE; SELECT id AS open_id FROM public.reading_editions WHERE edition_key = 'dg-open' \gset
SELECT id AS hidden_id FROM public.reading_editions WHERE edition_key = 'dg-hidden' \gset
:as_admin
SELECT public.s_check(public.reading_admin_new_book_preview(:'open_id')->>'ready' = 'true' AND (public.reading_admin_new_book_preview(:'open_id')->>'devices')::int = 1, 'preview counts phones that want it');
SELECT public.s_check(public.reading_admin_new_book_preview(:'hidden_id')->>'ready' = 'false' AND public.reading_admin_new_book_send(:'hidden_id')->>'result' = 'not_ready', 'hidden books are never announced');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 0 FROM public.push_outbox), 'a preview sends nothing');
:as_admin
SELECT public.s_check(public.reading_admin_new_book_send(:'open_id')->>'result' = 'queued' AND public.reading_admin_new_book_send(:'open_id')->>'result' = 'already', 'sent once');
RESET ROLE;
SELECT private.reading_push_tick();
SELECT public.s_check((SELECT count(*) = 1 FROM net.t_calls) AND (SELECT headers->>'x-push-secret' = (SELECT secret FROM private.push_config) FROM net.t_calls), 'the tick wakes the sender with the secret');
SELECT set_config('request.jwt.claims', '', false); SET ROLE service_role;
SELECT public.s_check(public.reading_sender_check('wrong') IS FALSE, 'wrong secret');
SELECT public.reading_sender_claim() AS claim \gset
SELECT public.s_check(jsonb_array_length((:'claim'::jsonb)->'messages') = 1 AND (:'claim'::jsonb)#>>'{messages,0,token}' = 'ExponentPushToken[one]', 'only the phone that wants new books');
SELECT public.s_check(jsonb_array_length(public.reading_sender_claim()->'ids') = 0, 'never claimed twice');
SELECT public.reading_sender_finish(ARRAY[((:'claim'::jsonb)#>>'{ids,0}')::bigint], '[{"ticketId":"t1","token":"ExponentPushToken[one]"}]'::jsonb, '{}', '{}');
RESET ROLE;
SELECT public.s_check((SELECT status = 'sent' FROM public.push_outbox), 'marked sent');
UPDATE public.push_tickets SET created_at = now() - interval '20 minutes';
SET ROLE service_role;
SELECT public.s_check(public.reading_sender_receipts()#>>'{0,ticketId}' = 't1', 'receipt due');
SELECT public.reading_sender_receipts_done(ARRAY['t1'], ARRAY['ExponentPushToken[one]']);
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 1 FROM public.push_tokens) AND (SELECT count(*) = 0 FROM public.push_tickets), 'dead token removed');
-- a phone moves with whoever signs in on it, and signing out removes it
:as_m4
SELECT public.reading_push_register('ExponentPushToken[three]', 'ios');
:as_m3
SELECT public.reading_push_unregister('ExponentPushToken[three]');
RESET ROLE;
SELECT public.s_check((SELECT user_id = :'member4' FROM public.push_tokens), 'the old owner cannot remove it');
:as_m4
SELECT public.reading_push_unregister('ExponentPushToken[three]');
RESET ROLE;
SELECT public.s_check((SELECT count(*) = 0 FROM public.push_tokens), 'unregistered');
DO $$ BEGIN RAISE NOTICE 'PASS tokens, settings, new-book message and sender'; END $$;

-- orders: shipped queues one message and never stands in the way
DELETE FROM public.push_outbox;
INSERT INTO public.orders (order_no, user_id, delivery_method) VALUES ('A1', :'member1', 'كارگو ئارقىلىق'), ('A2', :'member1', 'دۇكاندىن ئېلىش'), ('A3', NULL, 'كارگو ئارقىلىق'), ('A4', :'member1', NULL);
UPDATE public.orders SET status = 'confirmed';
SELECT public.s_check((SELECT count(*) = 0 FROM public.push_outbox), 'only shipped counts');
UPDATE public.orders SET status = 'shipped';
SELECT public.s_check((SELECT count(*) = 2 AND bool_and(body = 'زاكازىڭىز يولغا چىقتى') FROM public.push_outbox), 'cargo and undecided, not pickup or guest');
UPDATE public.orders SET status = 'processing'; UPDATE public.orders SET status = 'shipped';
SELECT public.s_check((SELECT count(*) = 2 FROM public.push_outbox), 'once per order');
ALTER TABLE public.push_outbox ADD CONSTRAINT t_broken CHECK (false) NOT VALID;
INSERT INTO public.orders (order_no, user_id, delivery_method) VALUES ('A5', :'member1', 'كارگو ئارقىلىق');
UPDATE public.orders SET status = 'shipped' WHERE order_no = 'A5';
SELECT public.s_check((SELECT status = 'shipped' FROM public.orders WHERE order_no = 'A5'), 'a broken queue never blocks an order');
ALTER TABLE public.push_outbox DROP CONSTRAINT t_broken;
SELECT id AS pickup FROM public.orders WHERE order_no = 'A2' \gset
SELECT id AS cargo FROM public.orders WHERE order_no = 'A1' \gset
:as_admin
SELECT public.s_check(public.reading_admin_pickup_preview(:'pickup')->>'body' = 'زاكازىڭىزنى دۇكاندىن ئالسىڭىز بولىدۇ'
  AND public.reading_admin_pickup_preview(:'cargo')->>'ready' = 'false', 'pickup only');
SELECT public.s_check(public.reading_admin_pickup_send(:'pickup')->>'result' = 'queued' AND public.reading_admin_pickup_send(:'pickup')->>'result' = 'already', 'once');
:as_m1
SELECT public.s_fails(format('SELECT public.reading_admin_pickup_send(%L)', :'pickup'), '42501');
RESET ROLE;
SELECT public.s_check((SELECT status = 'shipped' FROM public.orders WHERE id = :'pickup'), 'the order is as the admin left it');
DO $$ BEGIN RAISE NOTICE 'PASS order messages'; END $$;

-- deleting an account takes the member's things with it
DELETE FROM public.admin_users WHERE user_id = :'member1';
DELETE FROM public.profiles WHERE id = :'member1';
UPDATE public.orders SET user_id = NULL WHERE user_id = :'member1';
DELETE FROM auth.users WHERE id = :'member1';
SELECT public.s_check((SELECT count(*) = 0 FROM public.reading_likes) AND (SELECT count(*) = 0 FROM public.reading_member_progress)
  AND (SELECT count(*) = 0 FROM public.reading_comments WHERE user_id = :'member1'), 'account deletion cascades');
DO $$ BEGIN RAISE NOTICE 'PASS account deletion'; END $$;
