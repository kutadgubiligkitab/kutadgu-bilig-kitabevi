-- Rollback of Stage 174. The three replaced functions are put back as before (Stage 168 and Stage 169).
-- Deleted by this rollback: which books were taken off a list, the counts since a reset (old numbers show again) and the
-- dates of full clears. History that a member cleared with «ھەممىنى پۈتۈنلەي تازىلاش» stays cleared. No other data changes.

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_progress_save(p_edition_key text, p_page_number integer, p_page_count integer, p_seen integer[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_seen integer[]; v_number integer;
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
  INSERT INTO public.reading_member_progress AS m (user_id, edition_key, page_number, page_count, seen, finished_at)
  VALUES (v_uid, p_edition_key, v_number, p_page_count, v_seen,
    CASE WHEN p_page_count = ANY (v_seen) AND cardinality(v_seen) >= ceil(p_page_count * 0.8) THEN now() END)
  ON CONFLICT (user_id, edition_key) DO UPDATE SET page_number = excluded.page_number, page_count = excluded.page_count, seen = excluded.seen,
    finished_at = coalesce(m.finished_at, excluded.finished_at), updated_at = now();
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
        'booksRead', count(*) FILTER (WHERE p.finished_at IS NOT NULL),
        'pagesRead', coalesce(sum(cardinality(p.seen)), 0),
        'booksThisMonth', count(*) FILTER (WHERE p.finished_at >= v_month))
      FROM public.reading_member_progress p WHERE p.user_id = v_uid),
    'reading', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('editionId', p.edition_key, 'pageNumber', p.page_number, 'pageCount', p.page_count) AS item
        FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.finished_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x), '[]'::jsonb),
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
        WHERE p.user_id = v_owner AND p.finished_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END,
    'liked', CASE WHEN v_see THEN coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(l.edition_key) AS card FROM public.reading_likes l
        WHERE l.user_id = v_owner ORDER BY l.created_at DESC LIMIT 100) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END);
END
$$;

DROP FUNCTION IF EXISTS public.reading_progress_hide(text, boolean);
DROP FUNCTION IF EXISTS public.reading_history_reset(boolean);
DROP FUNCTION IF EXISTS public.reading_history_state();
DROP TABLE IF EXISTS public.reading_history_clears;
ALTER TABLE public.reading_member_progress DROP COLUMN IF EXISTS hidden_at;
ALTER TABLE public.reading_member_progress DROP COLUMN IF EXISTS stats_seen;
ALTER TABLE public.reading_member_progress DROP COLUMN IF EXISTS stats_finished_at;

NOTIFY pgrst, 'reload schema';

COMMIT;
