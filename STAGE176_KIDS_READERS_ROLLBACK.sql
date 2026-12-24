-- Undoes STAGE176_KIDS_READERS.sql. The two switches (including the one-time start on shop books) and the members'
-- «ئوقۇپ بولدۇم» marks are removed with them; nothing that existed before is touched, and the reading history reset is
-- put back as Stage 174 wrote it.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.reading_history_reset(p_everything boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_at timestamptz;
BEGIN
  IF p_everything IS NULL THEN RAISE EXCEPTION 'Choose what to reset' USING errcode = '22023'; END IF;
  IF NOT p_everything THEN
    UPDATE public.reading_member_progress SET stats_seen = '{}', stats_finished_at = NULL WHERE user_id = v_uid;
    RETURN jsonb_build_object('result', 'ok');
  END IF;
  DELETE FROM public.reading_member_progress WHERE user_id = v_uid;
  INSERT INTO public.reading_history_clears (user_id, cleared_at) VALUES (v_uid, clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE SET cleared_at = excluded.cleared_at
  RETURNING cleared_at INTO v_at;
  RETURN jsonb_build_object('result', 'ok', 'clearedAt', v_at);
END
$$;

DROP FUNCTION IF EXISTS public.reading_kids_shelf();
DROP FUNCTION IF EXISTS public.reading_kids_marks();
DROP FUNCTION IF EXISTS public.reading_kids_mark_set(text, boolean, integer);
DROP FUNCTION IF EXISTS public.reading_admin_kids();
DROP FUNCTION IF EXISTS public.reading_admin_kids_set(uuid, boolean, boolean);

DROP TABLE IF EXISTS public.reading_kids_finished;

ALTER TABLE public.reading_editions DROP CONSTRAINT IF EXISTS reading_editions_kids_recommend_check;
ALTER TABLE public.reading_editions DROP COLUMN IF EXISTS kids_recommended_at;
ALTER TABLE public.reading_editions DROP COLUMN IF EXISTS is_kids;
ALTER TABLE public.books DROP COLUMN IF EXISTS is_kids;

NOTIFY pgrst, 'reload schema';

COMMIT;
