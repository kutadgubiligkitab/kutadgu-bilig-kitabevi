-- Stage 197: per-reader limits kept in the database, and a fixed search_path on five functions.
--
-- 1. «سۆھبەت» posts, comments and reading comments: the pauses and daily limits count what was written, in
--    private.reading_creations (one row for each, kept for a day, as Stage 194 does for readers' notes). The limits
--    themselves are unchanged.
-- 2. Orders a reader places (create_member_order and create_member_volume_order share one allowance): 20 seconds apart,
--    at most 10 an hour and 20 a day. Orders the shop makes for someone are not counted. An order sent again with the
--    same number is answered as before.
-- 3. Feedback: 60 seconds apart, at most 5 a day. The same feedback sent again is answered as before.
-- 4. Five functions get a fixed search_path.
--
-- Functions are changed by replacing one phrase inside each, so the rest of the live text is left as it is. Stops without
-- changing anything if a function does not read as expected. Safe to run twice.
-- Running Stage 168, 172, 173, 178A, 179, 181 or 189 again can put back the old counting: run this one again after it.
-- Undo: STAGE197_MEMBER_LIMITS_ROLLBACK.sql

BEGIN;
-- give up rather than make readers wait behind this change
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 197: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- ------------------------------------------------------------------ 1. what was written, whether or not it is still there
CREATE TABLE IF NOT EXISTS private.reading_creations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('post', 'reply', 'comment')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_creations_idx ON private.reading_creations (user_id, kind, created_at);
ALTER TABLE private.reading_creations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.reading_creations FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.reading_creation_note()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM private.reading_creations c WHERE c.user_id = NEW.user_id AND c.created_at <= clock_timestamp() - interval '24 hours';
  INSERT INTO private.reading_creations (user_id, kind) VALUES (NEW.user_id, TG_ARGV[0]);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.reading_creation_note() FROM public, anon, authenticated;

-- nothing may be written between copying the last day and starting to count it
LOCK TABLE public.reading_posts, public.reading_post_replies, public.reading_comments IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO private.reading_creations (user_id, kind, created_at)
  SELECT x.user_id, x.kind, x.created_at
    FROM (SELECT p.user_id, 'post'::text AS kind, p.created_at FROM public.reading_posts p
          UNION ALL SELECT r.user_id, 'reply', r.created_at FROM public.reading_post_replies r
          UNION ALL SELECT c.user_id, 'comment', c.created_at FROM public.reading_comments c) x
   WHERE x.created_at > now() - interval '24 hours' AND NOT EXISTS (SELECT 1 FROM private.reading_creations);

CREATE OR REPLACE TRIGGER reading_posts_creation AFTER INSERT ON public.reading_posts
  FOR EACH ROW EXECUTE FUNCTION private.reading_creation_note('post');
CREATE OR REPLACE TRIGGER reading_post_replies_creation AFTER INSERT ON public.reading_post_replies
  FOR EACH ROW EXECUTE FUNCTION private.reading_creation_note('reply');
CREATE OR REPLACE TRIGGER reading_comments_creation AFTER INSERT ON public.reading_comments
  FOR EACH ROW EXECUTE FUNCTION private.reading_creation_note('comment');

SELECT pg_temp.patch('public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text)',
  $old$EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '30 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'post' AND x.created_at > clock_timestamp() - interval '30 seconds')$new$);
SELECT pg_temp.patch('public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text)',
  $old$(SELECT count(*) FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'post' AND x.created_at > clock_timestamp() - interval '24 hours')$new$);
SELECT pg_temp.patch('public.reading_reply_add(uuid,text,uuid,text)',
  $old$EXISTS (SELECT 1 FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '10 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'reply' AND x.created_at > clock_timestamp() - interval '10 seconds')$new$);
SELECT pg_temp.patch('public.reading_reply_add(uuid,text,uuid,text)',
  $old$(SELECT count(*) FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'reply' AND x.created_at > clock_timestamp() - interval '24 hours')$new$);
SELECT pg_temp.patch('public.reading_comment_add(text,text,uuid)',
  $old$EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '15 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM private.reading_creations c WHERE c.user_id = v_uid AND c.kind = 'comment' AND c.created_at > clock_timestamp() - interval '15 seconds')$new$);
SELECT pg_temp.patch('public.reading_comment_add(text,text,uuid)',
  $old$(SELECT count(*) FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM private.reading_creations c WHERE c.user_id = v_uid AND c.kind = 'comment' AND c.created_at > clock_timestamp() - interval '24 hours')$new$);

-- ------------------------------------------------------------------ 2. orders a reader places
CREATE OR REPLACE FUNCTION private.kutadgu_orders_quota()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN RETURN NEW; END IF;
  -- one reader's orders are counted one at a time
  PERFORM pg_advisory_xact_lock(88197, hashtext(v_uid::text));
  -- the same order sent again keeps its «already saved» answer
  IF EXISTS (SELECT 1 FROM public.orders o WHERE o.order_no = NEW.order_no) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.orders o WHERE o.user_id = v_uid AND o.created_at > clock_timestamp() - interval '20 seconds') THEN
    RAISE EXCEPTION 'order_too_fast' USING ERRCODE = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.orders o WHERE o.user_id = v_uid AND o.created_at > clock_timestamp() - interval '1 hour') >= 10
     OR (SELECT count(*) FROM public.orders o WHERE o.user_id = v_uid AND o.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'order_limit' USING ERRCODE = 'P0605';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.kutadgu_orders_quota() FROM public, anon, authenticated;
CREATE OR REPLACE TRIGGER orders_member_quota BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION private.kutadgu_orders_quota();

-- ------------------------------------------------------------------ 3. feedback
CREATE OR REPLACE FUNCTION private.website_feedback_quota()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(88198, hashtext(v_uid::text));
  IF EXISTS (SELECT 1 FROM public.website_feedback f WHERE f.id = NEW.id) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.website_feedback f WHERE f.user_id = v_uid AND f.created_at > clock_timestamp() - interval '60 seconds') THEN
    RAISE EXCEPTION 'feedback_too_fast' USING ERRCODE = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.website_feedback f WHERE f.user_id = v_uid AND f.created_at > clock_timestamp() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION 'feedback_limit' USING ERRCODE = 'P0605';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.website_feedback_quota() FROM public, anon, authenticated;
CREATE INDEX IF NOT EXISTS website_feedback_user_created_idx ON public.website_feedback (user_id, created_at);
CREATE OR REPLACE TRIGGER website_feedback_quota BEFORE INSERT ON public.website_feedback
  FOR EACH ROW EXECUTE FUNCTION private.website_feedback_quota();

-- ------------------------------------------------------------------ 4. search_path
ALTER FUNCTION public.catalog_identity_key(text) SET search_path = pg_catalog, public;
ALTER FUNCTION public.catalog_credit_legacy_ambiguous(text) SET search_path = pg_catalog, public;
ALTER FUNCTION public.catalog_credit_legacy_join(text[]) SET search_path = pg_catalog, public;
ALTER FUNCTION public.website_feedback_normalize(text) SET search_path = pg_catalog, public;
ALTER FUNCTION public.book_price_batch_new_cents(bigint, text, bigint, bigint) SET search_path = pg_catalog, public;

-- Final check: nothing is kept unless everything above is in place.
DO $$
DECLARE v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text)',
      'public.reading_reply_add(uuid,text,uuid,text)', 'public.reading_comment_add(text,text,uuid)'] LOOP
    IF (SELECT count(*) FROM regexp_matches(pg_get_functiondef(v_fn::regprocedure), 'private\.reading_creations', 'g')) <> 2 THEN
      RAISE EXCEPTION 'Stage 197: % does not count what was written', v_fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgname IN
        ('reading_posts_creation', 'reading_post_replies_creation', 'reading_comments_creation', 'orders_member_quota', 'website_feedback_quota')) <> 5 THEN
    RAISE EXCEPTION 'Stage 197: a trigger is missing';
  END IF;
  IF has_table_privilege('anon', 'private.reading_creations', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('authenticated', 'private.reading_creations', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'Stage 197: the count table is open to readers';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
        'public.catalog_identity_key(text)'::regprocedure, 'public.catalog_credit_legacy_ambiguous(text)'::regprocedure,
        'public.catalog_credit_legacy_join(text[])'::regprocedure, 'public.website_feedback_normalize(text)'::regprocedure,
        'public.book_price_batch_new_cents(bigint,text,bigint,bigint)'::regprocedure)
        AND p.proconfig @> ARRAY['search_path=pg_catalog, public']) <> 5 THEN
    RAISE EXCEPTION 'Stage 197: a search_path is not set';
  END IF;
END
$$;

COMMIT;
