-- Rollback of STAGE169_READING_SOCIAL.sql. Roll the website back first, then run this.
--
-- DELETED with it: every forum post and reply, follows, reports of posts, replies and members, author biographies, author
-- merges and author follows, the notification lists, the four new notification switches, profile photo and list privacy
-- settings (a member who had narrowed their lists keeps the Stage 168 switch on), and waiting messages of the four new kinds.
-- Kept: book comments and their reports, likes, blocks, stopped members, word list, quotes, bookmarks, progress, names and
-- bios, push tokens, and everything outside the reading community. Uploaded photo files stay in the storage bucket, which is
-- made private; delete the bucket "reading-avatars" in the dashboard if wanted.
--
-- The functions under "Stage 168 versions" are copied unchanged from STAGE168_READING_COMMUNITY.sql.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'reading-social-tick';
  END IF;
END
$$;

DROP POLICY IF EXISTS "reading avatars: member upload" ON storage.objects;
DROP POLICY IF EXISTS "reading avatars: admin author photos" ON storage.objects;
UPDATE storage.buckets SET public = false WHERE id = 'reading-avatars';

-- ---------------------------------------------------------------- Stage 168 versions

CREATE OR REPLACE FUNCTION public.reading_comments_list(p_edition_key text, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50); v_items jsonb; v_count integer;
BEGIN
  IF NOT private.reading_edition_public(p_edition_key) THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false); END IF;
  WITH hidden AS (SELECT b.blocked_user_id AS id FROM public.reading_blocks b WHERE b.blocker_id = v_uid),
  page AS (
    SELECT c.* FROM public.reading_comments c
    WHERE c.edition_key = p_edition_key AND c.parent_id IS NULL AND c.status = 'visible'
      AND (p_before IS NULL OR c.created_at < p_before) AND c.user_id NOT IN (SELECT id FROM hidden)
    ORDER BY c.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', private.reading_name(p.user_id), 'body', p.body, 'createdAt', p.created_at, 'mine', coalesce(p.user_id = v_uid, false),
      'replies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', private.reading_name(r.user_id), 'body', r.body,
                    'createdAt', r.created_at, 'mine', coalesce(r.user_id = v_uid, false)) ORDER BY r.created_at)
                  FROM public.reading_comments r
                  WHERE r.parent_id = p.id AND r.status = 'visible' AND r.user_id NOT IN (SELECT id FROM hidden)), '[]'::jsonb)
    ) ORDER BY p.created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page p;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_add(p_edition_key text, p_body text, p_parent_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_body text := btrim(coalesce(p_body, '')); v_target public.reading_comments; v_parent uuid; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(88168, hashtext(v_uid::text));
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = v_uid AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid) THEN RAISE EXCEPTION 'Commenting is not allowed' USING errcode = 'P0602'; END IF;
  IF NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN RAISE EXCEPTION 'Comment is empty or too long' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v_body) THEN RAISE EXCEPTION 'Comment has a blocked word' USING errcode = 'P0603'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '15 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  IF p_parent_id IS NOT NULL THEN
    SELECT * INTO v_target FROM public.reading_comments c WHERE c.id = p_parent_id AND c.edition_key = p_edition_key AND c.status = 'visible';
    IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
    -- replies are one level deep: a reply to a reply sits under the same comment
    v_parent := coalesce(v_target.parent_id, v_target.id);
  END IF;
  INSERT INTO public.reading_comments (edition_key, user_id, parent_id, body) VALUES (p_edition_key, v_uid, v_parent, v_body) RETURNING id INTO v_id;
  IF v_target.id IS NOT NULL AND v_target.user_id <> v_uid
     AND NOT EXISTS (SELECT 1 FROM public.reading_blocks b WHERE b.blocker_id = v_target.user_id AND b.blocked_user_id = v_uid) THEN
    INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
    VALUES ('reply', v_target.user_id, 'ئىنكاسىڭىزغا جاۋاب كەلدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'reply', 'editionId', p_edition_key, 'commentId', v_id), 'reply:' || v_id)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_block(p_comment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); c public.reading_comments; v_name text;
BEGIN
  PERFORM pg_advisory_xact_lock(88170, hashtext(v_uid::text));
  SELECT * INTO c FROM public.reading_comments x WHERE x.id = p_comment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
  IF c.user_id = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  IF (SELECT count(*) FROM public.reading_blocks b WHERE b.blocker_id = v_uid) >= 200 THEN RAISE EXCEPTION 'Block limit' USING errcode = 'P0605'; END IF;
  v_name := private.reading_name(c.user_id);
  INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (v_uid, c.user_id, v_name)
  ON CONFLICT (blocker_id, blocked_user_id) DO NOTHING;
  IF FOUND AND NOT EXISTS (SELECT 1 FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.comment_id = c.id) THEN
    INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_id, author_name, edition_key, snapshot, reason)
    VALUES (v_uid, c.id, c.user_id, v_name, c.edition_key, c.body, 'blocked');
  END IF;
  RETURN jsonb_build_object('result', 'blocked');
END
$$;

CREATE OR REPLACE FUNCTION private.reading_profile_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('displayName', coalesce(m.display_name, ''), 'bio', coalesce(m.bio, ''), 'hideReading', coalesce(m.hide_reading, false),
    'rulesAccepted', m.rules_accepted_at IS NOT NULL, 'suggestedName', private.reading_suggested_name(p_user))
  FROM (SELECT 1) one LEFT JOIN public.reading_member_profiles m ON m.user_id = p_user
$$;

CREATE OR REPLACE FUNCTION private.reading_check_name(p_name text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v) < 2 OR char_length(v) > 40 OR position('@' IN v) > 0 THEN RAISE EXCEPTION 'Invalid name' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v) THEN RAISE EXCEPTION 'Name has a blocked word' USING errcode = 'P0603'; END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_profile_save(p_display_name text, p_bio text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name);
  v_bio text := btrim(regexp_replace(coalesce(p_bio, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v_bio) > 120 THEN RAISE EXCEPTION 'Bio is too long' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v_bio) THEN RAISE EXCEPTION 'Bio has a blocked word' USING errcode = 'P0603'; END IF;
  INSERT INTO public.reading_member_profiles (user_id, display_name, bio) VALUES (v_uid, v_name, v_bio)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, bio = excluded.bio, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_privacy_set(p_hide boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  INSERT INTO public.reading_member_profiles (user_id, hide_reading) VALUES (v_uid, coalesce(p_hide, false))
  ON CONFLICT (user_id) DO UPDATE SET hide_reading = excluded.hide_reading, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_community_counts()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object('openReports', (SELECT count(*) FROM public.reading_comment_reports r WHERE r.status = 'open'));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_reports(p_open boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(x.item) FROM (
    SELECT jsonb_build_object('id', r.id, 'author', r.author_name, 'body', r.snapshot, 'reason', r.reason, 'status', r.status,
      'createdAt', r.created_at, 'editionKey', r.edition_key,
      'title', coalesce((SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = r.edition_key), r.edition_key),
      'commentExists', EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = r.comment_id AND c.status = 'visible'),
      'authorExists', r.author_id IS NOT NULL,
      'authorBanned', EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id)) AS item
    FROM public.reading_comment_reports r
    WHERE (r.status = 'open') = coalesce(p_open, true)
    ORDER BY r.created_at DESC LIMIT 200) x), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_resolve_report(p_report_id uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); r public.reading_comment_reports; v_status text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('remove', 'ban', 'dismiss') THEN RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  SELECT * INTO r FROM public.reading_comment_reports x WHERE x.id = p_report_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'open' THEN RETURN jsonb_build_object('result', 'stale'); END IF;
  IF p_action = 'dismiss' THEN
    v_status := 'dismissed';
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (id = r.id OR (r.comment_id IS NOT NULL AND comment_id = r.comment_id));
  ELSE
    IF p_action = 'ban' THEN
      IF r.author_id IS NULL THEN RETURN jsonb_build_object('result', 'no_author'); END IF;
      IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = r.author_id) THEN RETURN jsonb_build_object('result', 'protected'); END IF;
      INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (r.author_id, r.author_name, v_admin) ON CONFLICT DO NOTHING;
    END IF;
    v_status := CASE WHEN p_action = 'ban' THEN 'banned' ELSE 'removed' END;
    UPDATE public.reading_comments SET status = 'removed' WHERE id = r.comment_id;
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (id = r.id OR (r.comment_id IS NOT NULL AND comment_id = r.comment_id));
  END IF;
  RETURN jsonb_build_object('result', v_status);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_sender_claim()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_ids bigint[];
BEGIN
  -- a message older than a day is no longer news; one that was tried twice is given up
  UPDATE public.push_outbox SET status = 'skipped', done_at = now() WHERE status = 'queued' AND created_at < now() - interval '24 hours';
  UPDATE public.push_outbox SET status = 'failed', done_at = now() WHERE status = 'sending' AND attempts >= 2 AND claimed_at < now() - interval '10 minutes';
  WITH picked AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.status = 'queued' OR (o.status = 'sending' AND o.claimed_at < now() - interval '10 minutes')
    ORDER BY o.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.push_outbox o SET status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.id
  )
  SELECT array_agg(id) INTO v_ids FROM claimed;
  RETURN jsonb_build_object('ids', coalesce(to_jsonb(v_ids), '[]'::jsonb), 'messages', coalesce((
    SELECT jsonb_agg(jsonb_build_object('outboxId', o.id, 'token', t.token, 'title', o.title, 'body', o.body, 'data', o.data) ORDER BY o.id)
    FROM public.push_outbox o
    JOIN public.push_tokens t ON o.user_id IS NULL OR t.user_id = o.user_id
    LEFT JOIN public.push_settings s ON s.user_id = t.user_id
    WHERE o.id = ANY (coalesce(v_ids, '{}'::bigint[]))
      AND CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true) ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION private.reading_push_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c private.push_config;
BEGIN
  DELETE FROM public.push_outbox WHERE status IN ('sent', 'skipped', 'failed') AND done_at < now() - interval '30 days' AND kind <> 'new_book';
  DELETE FROM public.reading_comment_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes') THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$$;

-- ---------------------------------------------------------------- Stage 169 functions

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_posts_list', 'reading_post_get', 'reading_post_add', 'reading_post_edit', 'reading_post_delete', 'reading_reply_add', 'reading_reply_edit', 'reading_reply_delete', 'reading_report', 'reading_block_member', 'reading_follow_set', 'reading_my_following', 'reading_my_followers', 'reading_member_page', 'reading_member_posts', 'reading_visibility_set', 'reading_my_member_key', 'reading_avatar_upload_ok', 'reading_photo_set', 'reading_sender_orphans', 'reading_edition_authors', 'reading_author_page', 'reading_authors_search', 'reading_author_follow_set', 'reading_admin_authors', 'reading_admin_author_save', 'reading_admin_author_merge', 'reading_admin_author_unmerge', 'reading_notices_list', 'reading_notices_read', 'reading_notify_settings_get', 'reading_notify_settings_set']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_blocked', 'reading_hidden', 'reading_has_link', 'reading_clean_text', 'reading_may_post', 'reading_person', 'reading_member_of', 'reading_visibility', 'reading_book_card', 'reading_post_json', 'reading_notify', 'reading_block', 'reading_report_add', 'reading_orphan_files', 'reading_author_root', 'reading_author_ids', 'reading_edition_authors', 'reading_social_tick', 'reading_author_placeholder']))
    -- the function that takes a whole post row goes before the table it names
    ORDER BY (p.proname = 'reading_post_json') DESC
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s', f.sig);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- tables and columns

DROP TABLE IF EXISTS public.reading_notices, public.reading_author_announced, public.reading_author_follows, public.reading_author_merges,
  public.reading_author_profiles, public.reading_reports, public.reading_follows, public.reading_post_replies, public.reading_posts;

DELETE FROM public.push_outbox WHERE kind IN ('post_reply', 'follow_post', 'follow', 'author_book');
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup'));
ALTER TABLE public.push_outbox DROP COLUMN IF EXISTS actor_id;

ALTER TABLE public.push_settings DROP COLUMN IF EXISTS post_reply, DROP COLUMN IF EXISTS follow_post,
  DROP COLUMN IF EXISTS new_follower, DROP COLUMN IF EXISTS author_book;

ALTER TABLE public.reading_member_profiles DROP COLUMN IF EXISTS member_key, DROP COLUMN IF EXISTS photo_path,
  DROP COLUMN IF EXISTS list_visibility;
-- the shorter limit applies to new writes; a longer bio written meanwhile is left as it is
ALTER TABLE public.reading_member_profiles DROP CONSTRAINT IF EXISTS reading_member_profiles_bio_check;
ALTER TABLE public.reading_member_profiles ADD CONSTRAINT reading_member_profiles_bio_check CHECK (char_length(bio) <= 120) NOT VALID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles WHERE char_length(bio) > 120) THEN
    ALTER TABLE public.reading_member_profiles VALIDATE CONSTRAINT reading_member_profiles_bio_check;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
