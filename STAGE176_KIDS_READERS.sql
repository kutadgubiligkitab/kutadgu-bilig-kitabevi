-- Stage 176: «كىچىك ئوقۇرمەنلەر», the children's part of free reading.
--
--  * One «بالىلار كىتابى» switch on shop books and on reading books, and «بالىڭىزغا تەۋسىيە» on reading books that have it.
--  * «ئوقۇپ بولدۇم»: one row per member and finished kids book. A member reads only their own rows; nothing is counted
--    or listed for anyone else.
--  * «ھەممىنى پۈتۈنلەي تازىلاش» (reading_history_reset) removes those rows too. «پەقەت سانلارنى نۆلگە قايتۇرۇش» keeps them.
--
-- One-time start: the first time the shop switch is added, it is turned on for the books now in the shop's children
-- category (books.source = 'children.html'); their updated_at is left as it was. Running this file again changes no book.
-- No price, stock, order, payment, account or existing reading progress is changed. Safe to run again.
-- Rollback: STAGE176_KIDS_READERS_ROLLBACK.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regprocedure('public.reading_history_reset(boolean)') IS NULL THEN RAISE EXCEPTION 'Stage 176 requires Stage 174'; END IF;
END
$$;

-- ---------------------------------------------------------------- the switches

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books' AND column_name = 'is_kids') THEN
    ALTER TABLE public.books ADD COLUMN is_kids boolean NOT NULL DEFAULT false;
    ALTER TABLE public.books DISABLE TRIGGER books_touch_updated_at;
    UPDATE public.books SET is_kids = true WHERE source = 'children.html';
    ALTER TABLE public.books ENABLE TRIGGER books_touch_updated_at;
  END IF;
END
$$;

ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS is_kids boolean NOT NULL DEFAULT false;
-- when the admin picked it: the newest pick is shown first; NULL = not recommended
ALTER TABLE public.reading_editions ADD COLUMN IF NOT EXISTS kids_recommended_at timestamptz;
ALTER TABLE public.reading_editions DROP CONSTRAINT IF EXISTS reading_editions_kids_recommend_check;
ALTER TABLE public.reading_editions ADD CONSTRAINT reading_editions_kids_recommend_check CHECK (kids_recommended_at IS NULL OR is_kids);

-- ---------------------------------------------------------------- «ئوقۇپ بولدۇم»

CREATE TABLE IF NOT EXISTS public.reading_kids_finished (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL REFERENCES public.reading_editions(edition_key) ON UPDATE CASCADE ON DELETE CASCADE,
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, edition_key)
);
CREATE INDEX IF NOT EXISTS reading_kids_finished_edition_idx ON public.reading_kids_finished (edition_key);

ALTER TABLE public.reading_kids_finished ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reading_kids_finished FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.reading_kids_finished TO authenticated;
DROP POLICY IF EXISTS reading_kids_finished_own ON public.reading_kids_finished;
CREATE POLICY reading_kids_finished_own ON public.reading_kids_finished FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------- what the app reads and writes

-- the kids books that are public now, newest first, and the admin's picks, newest pick first
CREATE OR REPLACE FUNCTION public.reading_kids_shelf()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH kids AS (
    SELECT e.edition_key, e.first_published_at, e.kids_recommended_at FROM public.reading_editions e
    WHERE e.is_kids AND e.status = 'published' AND e.audience = 'public'
  )
  SELECT jsonb_build_object(
    'books', coalesce((SELECT jsonb_agg(k.edition_key ORDER BY k.first_published_at DESC NULLS LAST, k.edition_key) FROM kids k), '[]'::jsonb),
    'recommended', coalesce((SELECT jsonb_agg(k.edition_key ORDER BY k.kids_recommended_at DESC, k.edition_key) FROM kids k
      WHERE k.kids_recommended_at IS NOT NULL), '[]'::jsonb))
$$;

CREATE OR REPLACE FUNCTION public.reading_kids_marks()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(f.edition_key ORDER BY f.finished_at DESC, f.edition_key)
    FROM public.reading_kids_finished f WHERE f.user_id = v_uid), '[]'::jsonb);
END
$$;

-- Adds or removes the member's own mark. p_seconds_ago: how long ago the last page was reached, for a mark sent late
-- (the phone was offline). A mark from before the member last cleared their reading history is not brought back.
CREATE OR REPLACE FUNCTION public.reading_kids_mark_set(p_edition_key text, p_on boolean, p_seconds_ago integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_at timestamptz;
BEGIN
  IF p_edition_key IS NULL OR p_on IS NULL THEN RAISE EXCEPTION 'Choose a book' USING errcode = '22023'; END IF;
  IF NOT p_on THEN
    DELETE FROM public.reading_kids_finished WHERE user_id = v_uid AND edition_key = p_edition_key;
    RETURN jsonb_build_object('result', 'ok');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_editions e
      WHERE e.edition_key = p_edition_key AND e.is_kids AND e.status = 'published' AND e.audience = 'public') THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  v_at := clock_timestamp() - make_interval(secs => least(greatest(coalesce(p_seconds_ago, 0), 0), 31536000));
  IF EXISTS (SELECT 1 FROM public.reading_history_clears c WHERE c.user_id = v_uid AND c.cleared_at >= v_at) THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  INSERT INTO public.reading_kids_finished (user_id, edition_key, finished_at) VALUES (v_uid, p_edition_key, v_at)
  ON CONFLICT (user_id, edition_key) DO NOTHING;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- admin

CREATE OR REPLACE FUNCTION public.reading_admin_kids()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object(
    'kids', coalesce((SELECT jsonb_agg(e.id) FROM public.reading_editions e WHERE e.is_kids), '[]'::jsonb),
    'recommended', coalesce((SELECT jsonb_agg(e.id) FROM public.reading_editions e WHERE e.kids_recommended_at IS NOT NULL), '[]'::jsonb));
END
$$;

-- «بالىڭىزغا تەۋسىيە» exists only on a kids book: turning «بالىلار كىتابى» off turns it off too.
CREATE OR REPLACE FUNCTION public.reading_admin_kids_set(p_edition_id uuid, p_kids boolean, p_recommended boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  IF p_kids IS NULL OR p_recommended IS NULL THEN RAISE EXCEPTION 'Choose both switches' USING errcode = '22023'; END IF;
  UPDATE public.reading_editions SET is_kids = p_kids,
    kids_recommended_at = CASE WHEN p_kids AND p_recommended THEN coalesce(kids_recommended_at, clock_timestamp()) END
  WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('kids', p_kids, 'recommended', p_kids AND p_recommended);
END
$$;

-- ---------------------------------------------------------------- the member's reset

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
  DELETE FROM public.reading_kids_finished WHERE user_id = v_uid;
  INSERT INTO public.reading_history_clears (user_id, cleared_at) VALUES (v_uid, clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE SET cleared_at = excluded.cleared_at
  RETURNING cleared_at INTO v_at;
  RETURN jsonb_build_object('result', 'ok', 'clearedAt', v_at);
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_kids_shelf', 'reading_kids_marks', 'reading_kids_mark_set',
      'reading_admin_kids', 'reading_admin_kids_set'])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.proname = 'reading_kids_shelf' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
