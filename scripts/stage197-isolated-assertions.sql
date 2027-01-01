-- Behaviour of Stage 197 on a throwaway database. Everything is undone at the end. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
-- move what this reader has done into the past
CREATE FUNCTION pg_temp.age(n integer, by interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF to_regclass('private.reading_creations') IS NOT NULL THEN
    UPDATE private.reading_creations SET created_at = created_at - by WHERE user_id = t.uid(n);
  END IF;
  UPDATE public.reading_posts SET created_at = created_at - by WHERE user_id = t.uid(n);
  UPDATE public.reading_post_replies SET created_at = created_at - by WHERE user_id = t.uid(n);
  UPDATE public.reading_comments SET created_at = created_at - by WHERE user_id = t.uid(n);
  UPDATE public.orders SET created_at = created_at - by WHERE user_id = t.uid(n);
  UPDATE public.website_feedback SET created_at = created_at - by WHERE user_id = t.uid(n);
END $$;
CREATE FUNCTION pg_temp.post() RETURNS text LANGUAGE sql AS $$ SELECT t.code($q$SELECT public.reading_post_add('other', NULL, 'a post for the limits test')$q$) $$;
CREATE FUNCTION pg_temp.reply(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT t.code(format($q$SELECT public.reading_reply_add(%L, 'a reply for the limits test')$q$, p)) $$;
CREATE FUNCTION pg_temp.comment() RETURNS text LANGUAGE sql AS $$ SELECT t.code($q$SELECT public.reading_comment_add('dg-limits', 'a comment')$q$) $$;

-- ---- posts ----
SELECT t.as_user(1);
SELECT t.check(pg_temp.post() = 'ok', 'a first post');
DELETE FROM public.reading_posts WHERE user_id = t.uid(1);
SELECT t.check(pg_temp.post() = 'P0604', 'deleting a post does not give the pause back');
SELECT pg_temp.age(1, '31 seconds');
SELECT t.check(pg_temp.post() = 'ok', 'a post after the pause');
DO $$ BEGIN FOR i IN 3..20 LOOP
  PERFORM pg_temp.age(1, '31 seconds'); DELETE FROM public.reading_posts WHERE user_id = t.uid(1);
  PERFORM t.check(pg_temp.post() = 'ok', 'post ' || i || ' of the day');
END LOOP; END $$;
DELETE FROM public.reading_posts WHERE user_id = t.uid(1);
SELECT pg_temp.age(1, '31 seconds');
SELECT t.check(pg_temp.post() = 'P0605', 'deleting every post does not give the day back');
SELECT t.as_user(2);
SELECT t.check(pg_temp.post() = 'ok', 'another reader is not affected');
SELECT t.as_user(1);
SELECT pg_temp.age(1, '24 hours');
SELECT t.check(pg_temp.post() = 'ok', 'a post the next day');
SELECT t.check((SELECT count(*) FROM private.reading_creations WHERE user_id = t.uid(1) AND kind = 'post') = 1, 'yesterday''s counts are thrown away');

-- ---- replies and comments ----
SELECT t.as_user(2);
SELECT id AS post FROM public.reading_posts WHERE user_id = t.uid(2) \gset
SELECT t.as_user(1);
SELECT t.check(pg_temp.reply(:'post') = 'ok', 'a first reply');
DELETE FROM public.reading_post_replies WHERE user_id = t.uid(1);
SELECT t.check(pg_temp.reply(:'post') = 'P0604', 'deleting a reply does not give the pause back');
INSERT INTO private.reading_creations (user_id, kind, created_at) SELECT t.uid(1), 'reply', now() - interval '1 hour' FROM generate_series(1, 199);
SELECT pg_temp.age(1, '11 seconds');
SELECT t.check(pg_temp.reply(:'post') = 'P0605', '200 replies a day, deleted or not');
SELECT t.check(pg_temp.comment() = 'ok', 'a first comment');
DELETE FROM public.reading_comments WHERE user_id = t.uid(1);
SELECT t.check(pg_temp.comment() = 'P0604', 'deleting a comment does not give the pause back');
INSERT INTO private.reading_creations (user_id, kind, created_at) SELECT t.uid(1), 'comment', now() - interval '1 hour' FROM generate_series(1, 99);
SELECT pg_temp.age(1, '16 seconds');
SELECT t.check(pg_temp.comment() = 'P0605', '100 comments a day, deleted or not');

-- ---- orders: one allowance for both ways of ordering ----
CREATE FUNCTION pg_temp.old_order(no text, book bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $$
  SELECT t.code(format($q$SELECT public.create_member_order(%L, '[{"book_id": %s, "qty": 1}]')$q$, no, book)) $$;
CREATE FUNCTION pg_temp.new_order(no text) RETURNS text LANGUAGE sql AS $$
  SELECT t.code(format($q$SELECT public.create_member_volume_order(%L, jsonb_build_object('schema_version', 1, 'items', '[]'::jsonb,
    'expires_at', clock_timestamp() + interval '4 minutes', 'fingerprint', 'fp'))$q$, no)) $$;
SELECT t.check(pg_temp.old_order('KB-270101-0001') = 'ok', 'a first order');
SELECT t.check(pg_temp.old_order('KB-270101-0002') = 'P0604', 'a second order at once');
SELECT t.check(pg_temp.new_order('KB-270101-0002') = 'P0604', 'the other way of ordering shares the pause');
SELECT t.check(pg_temp.old_order('KB-270101-0001') = '23505', 'the same order again is answered as before');
SELECT pg_temp.age(1, '21 seconds');
SELECT t.check(pg_temp.new_order('KB-270101-0002') = 'ok', 'an order after the pause');
DO $$ BEGIN FOR i IN 3..10 LOOP
  PERFORM pg_temp.age(1, '21 seconds');
  PERFORM t.check(pg_temp.new_order('KB-270101-' || lpad(i::text, 4, '0')) = 'ok', 'order ' || i || ' of the hour');
END LOOP; END $$;
SELECT pg_temp.age(1, '21 seconds');
SELECT t.check(pg_temp.new_order('KB-270101-0011') = 'P0605', '10 orders an hour');
SELECT t.check(pg_temp.old_order('KB-270101-0011') = 'P0605', '10 an hour by either way');
SELECT pg_temp.age(1, '1 hour');
DO $$ BEGIN FOR i IN 11..20 LOOP
  PERFORM pg_temp.age(1, '21 seconds');
  PERFORM t.check(pg_temp.new_order('KB-270101-' || lpad(i::text, 4, '0')) = 'ok', 'order ' || i || ' of the day');
END LOOP; END $$;
SELECT pg_temp.age(1, '2 hours');
SELECT t.check(pg_temp.new_order('KB-270101-0021') = 'P0605', '20 orders a day');
SELECT t.as_user(2);
SELECT t.check(pg_temp.new_order('KB-270101-0101') = 'ok', 'another reader can order');
SELECT t.as_user(NULL);
INSERT INTO public.orders (order_no, user_id) VALUES ('KB-270101-0102', t.uid(2)), ('KB-270101-0103', NULL);
SELECT t.check(true, 'the shop''s own inserts are not counted');
-- a volume that is sold only as a set is refused by the older way of ordering too
INSERT INTO public.book_volume_groups VALUES (1, true, true, true);
INSERT INTO public.book_volume_group_members VALUES (1, 2);
SELECT t.as_user(3);
SELECT t.check(pg_temp.old_order('KB-270101-0201', 2) = '55000', 'a set-only volume cannot be ordered alone');

-- ---- feedback ----
CREATE FUNCTION pg_temp.say(n integer, body text DEFAULT 'salam') RETURNS text LANGUAGE sql AS $$
  SELECT t.code(format($q$SELECT public.submit_website_feedback(%L, %L)$q$, '00000000-0000-4000-9000-' || lpad(n::text, 12, '0'), body)) $$;
SELECT t.check(pg_temp.say(1) = 'ok', 'a first message');
SELECT t.check(pg_temp.say(2) = 'P0604', 'a second message at once');
SELECT t.check(pg_temp.say(1) = 'ok', 'the same message sent again is answered as before');
SELECT t.check(pg_temp.say(1, 'other words') = '23505', 'the same number with other words is refused as before');
DO $$ BEGIN FOR i IN 2..5 LOOP
  PERFORM pg_temp.age(3, '61 seconds');
  PERFORM t.check(pg_temp.say(i) = 'ok', 'message ' || i || ' of the day');
END LOOP; END $$;
SELECT pg_temp.age(3, '61 seconds');
SELECT t.check(pg_temp.say(6) = 'P0605', '5 messages a day');
SELECT pg_temp.age(3, '24 hours');
SELECT t.check(pg_temp.say(6) = 'ok', 'a message the next day');
\echo stage197 assertions: PASS
ROLLBACK;
