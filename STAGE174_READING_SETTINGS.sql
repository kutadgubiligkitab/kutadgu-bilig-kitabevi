-- Stage 174: the member's own reading list and numbers. A book can be taken off «ئوقۇۋاتقان كىتابلىرىم» (hidden, the place is
-- kept), and the member can count their numbers again from zero or clear their reading history.
--
-- Running this file changes and deletes no existing row. reading_member_progress gains three empty columns, one table and
-- three functions are new, and three functions are replaced. A member's own progress rows are deleted only when that member
-- asks for «ھەممىنى پۈتۈنلەي تازىلاش». The public read counts (private.reading_view_sessions, reading_view_stats) are kept
-- elsewhere and are never touched. Safe to run again. Rollback: STAGE174_READING_SETTINGS_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_member_progress') IS NULL THEN RAISE EXCEPTION 'Stage 174 requires Stage 168'; END IF;
END
$$;

-- hidden_at: off the member's list since then. stats_seen / stats_finished_at: what counts since the member's last reset;
-- while stats_seen is NULL there was no reset and seen / finished_at count.
ALTER TABLE public.reading_member_progress ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
ALTER TABLE public.reading_member_progress ADD COLUMN IF NOT EXISTS stats_seen integer[];
ALTER TABLE public.reading_member_progress ADD COLUMN IF NOT EXISTS stats_finished_at timestamptz;

-- when a member last cleared everything, so their other devices forget their saved places too
CREATE TABLE IF NOT EXISTS public.reading_history_clears (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  cleared_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.reading_history_clears ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reading_history_clears FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- new functions (each works on the caller's own rows only)

CREATE OR REPLACE FUNCTION public.reading_progress_hide(p_edition_key text, p_hidden boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  UPDATE public.reading_member_progress SET hidden_at = CASE WHEN coalesce(p_hidden, false) THEN clock_timestamp() END
  WHERE user_id = v_uid AND edition_key = p_edition_key;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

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

CREATE OR REPLACE FUNCTION public.reading_history_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object(
    'clearedAt', (SELECT c.cleared_at FROM public.reading_history_clears c WHERE c.user_id = v_uid),
    'hidden', coalesce((SELECT jsonb_agg(p.edition_key ORDER BY p.edition_key) FROM public.reading_member_progress p
      WHERE p.user_id = v_uid AND p.hidden_at IS NOT NULL), '[]'::jsonb));
END
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.reading_progress_hide(text, boolean)', 'public.reading_history_reset(boolean)', 'public.reading_history_state()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- replaced functions (their permissions stay as they are)

CREATE OR REPLACE FUNCTION public.reading_progress_save(p_edition_key text, p_page_number integer, p_page_count integer, p_seen integer[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_seen integer[]; v_number integer; v_since integer[];
BEGIN
  IF p_page_count IS NULL OR p_page_count < 1 OR p_page_count > 5000 OR NOT private.reading_edition_public(p_edition_key)
     OR coalesce(array_length(p_seen, 1), 0) > 5000 THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  IF (SELECT count(*) FROM public.reading_member_progress p WHERE p.user_id = v_uid) >= 500
     AND NOT EXISTS (SELECT 1 FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key) THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  v_number := least(greatest(coalesce(p_page_number, 1), 1), p_page_count);
  PERFORM pg_advisory_xact_lock(88171, hashtext(v_uid::text || p_edition_key));
  SELECT coalesce(array_agg(n ORDER BY n), '{}') INTO v_seen FROM (
    SELECT DISTINCT n FROM unnest(coalesce((SELECT p.seen FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key), '{}'::integer[])
      || coalesce(p_seen, '{}'::integer[])) AS n WHERE n BETWEEN 1 AND p_page_count
  ) s;
  -- after a reset the pages read since then are counted apart; NULL while there was no reset
  SELECT CASE WHEN p.stats_seen IS NULL THEN NULL ELSE coalesce((SELECT array_agg(n ORDER BY n) FROM (
      SELECT DISTINCT n FROM unnest(p.stats_seen || coalesce(p_seen, '{}'::integer[])) AS n WHERE n BETWEEN 1 AND p_page_count) s), '{}') END
    INTO v_since FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key;
  INSERT INTO public.reading_member_progress AS m (user_id, edition_key, page_number, page_count, seen, finished_at)
  VALUES (v_uid, p_edition_key, v_number, p_page_count, v_seen,
    CASE WHEN p_page_count = ANY (v_seen) AND cardinality(v_seen) >= ceil(p_page_count * 0.8) THEN now() END)
  ON CONFLICT (user_id, edition_key) DO UPDATE SET page_number = excluded.page_number, page_count = excluded.page_count, seen = excluded.seen,
    finished_at = coalesce(m.finished_at, excluded.finished_at), updated_at = now(), hidden_at = NULL, stats_seen = v_since,
    stats_finished_at = coalesce(m.stats_finished_at,
      CASE WHEN p_page_count = ANY (v_since) AND cardinality(v_since) >= ceil(p_page_count * 0.8) THEN now() END);
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_my_page()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
  v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul';
BEGIN
  RETURN jsonb_build_object(
    'profile', private.reading_profile_json(v_uid),
    'stats', (SELECT jsonb_build_object(
        'booksRead', count(*) FILTER (WHERE p.done_at IS NOT NULL),
        'pagesRead', coalesce(sum(p.pages), 0),
        'booksThisMonth', count(*) FILTER (WHERE p.done_at >= v_month))
      FROM (SELECT CASE WHEN m.stats_seen IS NULL THEN m.finished_at ELSE m.stats_finished_at END AS done_at,
              cardinality(coalesce(m.stats_seen, m.seen)) AS pages
            FROM public.reading_member_progress m WHERE m.user_id = v_uid) p),
    'reading', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('editionId', p.edition_key, 'pageNumber', p.page_number, 'pageCount', p.page_count) AS item
        FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.finished_at IS NULL AND p.hidden_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x), '[]'::jsonb),
    'liked', coalesce((SELECT jsonb_agg(l.edition_key ORDER BY l.created_at DESC) FROM public.reading_likes l WHERE l.user_id = v_uid), '[]'::jsonb),
    'comments', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('id', c.id, 'editionId', c.edition_key, 'body', c.body, 'createdAt', c.created_at, 'isReply', c.parent_id IS NOT NULL) AS item
        FROM public.reading_comments c WHERE c.user_id = v_uid AND c.status = 'visible' ORDER BY c.created_at DESC LIMIT 50) x), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_member_page(p_member_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_owner uuid := private.reading_member_of(p_member_key); m public.reading_member_profiles; v_vis text; v_see boolean; v_following boolean;
BEGIN
  IF v_owner IS NULL OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, v_owner)) THEN RETURN jsonb_build_object('found', false); END IF;
  SELECT * INTO m FROM public.reading_member_profiles x WHERE x.user_id = v_owner;
  v_vis := private.reading_visibility(v_owner);
  v_following := EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = v_owner);
  v_see := coalesce(v_uid = v_owner, false) OR v_vis = 'everyone' OR (v_vis = 'followers' AND v_following);
  RETURN jsonb_build_object('found', true, 'person', private.reading_person(v_owner), 'bio', m.bio,
    'mine', coalesce(v_uid = v_owner, false), 'following', v_following, 'listsVisible', v_see,
    'reading', CASE WHEN v_see THEN coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(p.edition_key) AS card FROM public.reading_member_progress p
        WHERE p.user_id = v_owner AND p.finished_at IS NULL AND p.hidden_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END,
    'liked', CASE WHEN v_see THEN coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(l.edition_key) AS card FROM public.reading_likes l
        WHERE l.user_id = v_owner ORDER BY l.created_at DESC LIMIT 100) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END);
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
