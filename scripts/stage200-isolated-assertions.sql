-- Behaviour of Stage 200 on a throwaway database. Never run on the live project. Everything here is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
\ir stage200-isolated-helpers.sql

-- deleted within the first hour: removed at once; an upload that was never posted keeps its hour
SELECT pg_temp.post(1, 'delete') AS a \gset
SELECT pg_temp.upload(1) AS unposted \gset
SELECT pg_temp.check(NOT pg_temp.removable(:'a') AND NOT pg_temp.removable(:'unposted'), 'posted and fresh pictures stay');
SELECT pg_temp.as_user(1); SELECT public.reading_post_delete(pg_temp.id('delete'));
SELECT pg_temp.check(pg_temp.removable(:'a'), 'a deleted post''s fresh picture goes at once');
SELECT pg_temp.check(NOT pg_temp.removable(:'unposted'), 'the unposted one still waits');
DELETE FROM storage.objects WHERE name = :'a';
SELECT private.reading_push_tick();
SELECT pg_temp.check((SELECT count(*) = 0 FROM private.reading_picture_changes), 'a removed file leaves no line');

-- removed by the shop, photo taken off by the writer, account deleted
SELECT pg_temp.post(1, 'removed') AS b \gset
SELECT pg_temp.as_user(3); SELECT public.reading_admin_moderate('post', pg_temp.id('removed'), 'delete');
SELECT pg_temp.check(pg_temp.removable(:'b'), 'removed by the shop');
SELECT pg_temp.post(1, 'edited') AS c \gset
SELECT pg_temp.as_user(1); SELECT public.reading_post_edit(pg_temp.id('edited'), p_body => 'edited', p_remove_image => true);
SELECT pg_temp.check(pg_temp.removable(:'c'), 'taken off the post');
SELECT pg_temp.post(2, 'account') AS d \gset
DELETE FROM auth.users WHERE id = pg_temp.uid(2);
SELECT pg_temp.check(pg_temp.removable(:'d'), 'the account is deleted');
INSERT INTO auth.users(id) VALUES (pg_temp.uid(2));
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at) VALUES (pg_temp.uid(2), 'ئوقۇرمەن 2', now());
DELETE FROM storage.objects;
SELECT private.reading_push_tick();

-- hidden: a new address, the post shows it, putting the post back keeps it
SELECT pg_temp.post(1, 'hide') AS old \gset
SELECT pg_temp.as_user(3); SELECT public.reading_admin_moderate('post', pg_temp.id('hide'), 'hide');
SELECT new_path AS new FROM private.reading_picture_changes WHERE old_path = :'old' \gset
SELECT pg_temp.check(:'new' ~ '^p/[0-9a-f-]{36}\.jpg$' AND :'new' <> :'old', 'a new random name');
SELECT pg_temp.check(NOT pg_temp.removable(:'old'), 'a hidden post keeps its file');
SELECT pg_temp.check(public.reading_sender_picture_moves() = jsonb_build_array(jsonb_build_object('from', :'old', 'to', :'new')), 'the sender is told');
SELECT pg_temp.check(public.reading_sender_picture_moved(:'old') = 'pending', 'not recorded while the old name is there');
SELECT pg_temp.check(pg_temp.path('hide') = :'old', 'the post is unchanged until the move');
TRUNCATE net.t_calls;
SELECT private.reading_push_tick();
SELECT pg_temp.check((SELECT count(*) = 1 FROM net.t_calls), 'a waiting move wakes the sender');
UPDATE storage.objects SET name = :'new', created_at = now() - interval '2 hours' WHERE name = :'old';
SELECT pg_temp.check(NOT pg_temp.removable(:'new'), 'a moved file is not removed before it is recorded');
SELECT pg_temp.check(public.reading_sender_picture_moved(:'old') = 'done', 'recorded');
SELECT pg_temp.check(pg_temp.path('hide') = :'new', 'the post points at the new name');
SELECT pg_temp.check((SELECT count(*) = 0 FROM private.reading_picture_changes), 'nothing is queued by the move itself');
SELECT pg_temp.check(public.reading_sender_picture_moved(:'old') = 'gone', 'recording twice does nothing');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(public.reading_post_get(pg_temp.id('hide'))->'post'->'image'->>'path' = :'new', 'the writer sees the picture');
SELECT pg_temp.as_user(3); SELECT public.reading_admin_moderate('post', pg_temp.id('hide'), 'ok');
SELECT pg_temp.check(pg_temp.path('hide') = :'new' AND NOT pg_temp.removable(:'new')
  AND (SELECT count(*) = 0 FROM private.reading_picture_changes), 'put back: same picture, nothing queued');

-- hidden by three reports too
SELECT pg_temp.post(1, 'reported') AS r \gset
SELECT pg_temp.as_user(2); SELECT public.reading_report('post', pg_temp.id('reported'), 'spam');
SELECT pg_temp.as_user(4); SELECT public.reading_report('post', pg_temp.id('reported'), 'abuse');
SELECT pg_temp.as_user(5); SELECT public.reading_report('post', pg_temp.id('reported'), 'other');
SELECT pg_temp.check((SELECT count(*) = 1 FROM private.reading_picture_changes WHERE old_path = :'r' AND new_path IS NOT NULL), 'reports move it too');

-- deleted while the move waits: removed, not moved
SELECT pg_temp.as_user(1); SELECT public.reading_post_delete(pg_temp.id('reported'));
SELECT pg_temp.check(pg_temp.removable(:'r') AND public.reading_sender_picture_moves() = '[]'::jsonb
  AND public.reading_sender_picture_moved(:'r') = 'gone', 'deleted first');

-- deleted after the file moved but before it was recorded: the file at the new name goes
SELECT pg_temp.post(1, 'between') AS e \gset
SELECT pg_temp.as_user(3); SELECT public.reading_admin_moderate('post', pg_temp.id('between'), 'hide');
SELECT new_path AS e2 FROM private.reading_picture_changes WHERE old_path = :'e' \gset
UPDATE storage.objects SET name = :'e2', created_at = now() - interval '2 hours' WHERE name = :'e';
SELECT pg_temp.as_user(1); SELECT public.reading_post_delete(pg_temp.id('between'));
SELECT pg_temp.check(pg_temp.removable(:'e2'), 'the moved file is removed');

-- only the server may ask or record
SELECT pg_temp.check(NOT has_function_privilege(r, f, 'execute'), r || ' may not call ' || f)
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['public.reading_sender_picture_moves()', 'public.reading_sender_picture_moved(text)']) f;
SELECT pg_temp.check(NOT has_table_privilege(r, 'private.reading_picture_changes', 'SELECT'), r || ' may not read the list')
FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;
SET LOCAL ROLE service_role;
SELECT public.reading_sender_picture_moves();
RESET ROLE;
ROLLBACK;
\echo stage200 assertions: PASS
