-- Undo of Stage 197: the three functions count the rows that are left again, the order and feedback limits and the count
-- table are removed, and the five functions have no fixed search_path again. Safe to run twice.

BEGIN;
-- give up rather than make readers wait behind this change
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 197 undo: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

SELECT pg_temp.patch('public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text)',
  $old$EXISTS (SELECT 1 FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'post' AND x.created_at > clock_timestamp() - interval '30 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '30 seconds')$new$);
SELECT pg_temp.patch('public.reading_post_add(text,text,text,text,text,boolean,text,bigint,text,text,text,text)',
  $old$(SELECT count(*) FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'post' AND x.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours')$new$);
SELECT pg_temp.patch('public.reading_reply_add(uuid,text,uuid,text)',
  $old$EXISTS (SELECT 1 FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'reply' AND x.created_at > clock_timestamp() - interval '10 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '10 seconds')$new$);
SELECT pg_temp.patch('public.reading_reply_add(uuid,text,uuid,text)',
  $old$(SELECT count(*) FROM private.reading_creations x WHERE x.user_id = v_uid AND x.kind = 'reply' AND x.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours')$new$);
SELECT pg_temp.patch('public.reading_comment_add(text,text,uuid)',
  $old$EXISTS (SELECT 1 FROM private.reading_creations c WHERE c.user_id = v_uid AND c.kind = 'comment' AND c.created_at > clock_timestamp() - interval '15 seconds')$old$,
  $new$EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '15 seconds')$new$);
SELECT pg_temp.patch('public.reading_comment_add(text,text,uuid)',
  $old$(SELECT count(*) FROM private.reading_creations c WHERE c.user_id = v_uid AND c.kind = 'comment' AND c.created_at > clock_timestamp() - interval '24 hours')$old$,
  $new$(SELECT count(*) FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '24 hours')$new$);

DROP TRIGGER IF EXISTS reading_posts_creation ON public.reading_posts;
DROP TRIGGER IF EXISTS reading_post_replies_creation ON public.reading_post_replies;
DROP TRIGGER IF EXISTS reading_comments_creation ON public.reading_comments;
DROP FUNCTION IF EXISTS private.reading_creation_note();
DROP TABLE IF EXISTS private.reading_creations;
DROP TRIGGER IF EXISTS orders_member_quota ON public.orders;
DROP FUNCTION IF EXISTS private.kutadgu_orders_quota();
DROP TRIGGER IF EXISTS website_feedback_quota ON public.website_feedback;
DROP FUNCTION IF EXISTS private.website_feedback_quota();
DROP INDEX IF EXISTS public.website_feedback_user_created_idx;

ALTER FUNCTION public.catalog_identity_key(text) RESET search_path;
ALTER FUNCTION public.catalog_credit_legacy_ambiguous(text) RESET search_path;
ALTER FUNCTION public.catalog_credit_legacy_join(text[]) RESET search_path;
ALTER FUNCTION public.website_feedback_normalize(text) RESET search_path;
ALTER FUNCTION public.book_price_batch_new_cents(bigint, text, bigint, bigint) RESET search_path;

COMMIT;
