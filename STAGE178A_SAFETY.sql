-- Stage 178A: «سۆھبەت» safety. Per-feature switches, four report reasons with a note, bans that end by themselves,
-- admin hide/delete/ban on the reported item, and forum rules the shop can edit.
--
-- No existing post, reply, comment, report, ban, account, price, stock, order or payment is changed. Columns are added,
-- some allowed values are added to checks, and two small tables are new. Both new tables have row level security and no
-- policy. Safe to run again. Rollback: STAGE178A_SAFETY_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_reply_likes') IS NULL THEN RAISE EXCEPTION 'Stage 178A requires Stage 173'; END IF;
END
$$;

-- ---------------------------------------------------------------- new tables

-- off / only the shop's own account / everyone. A new part of the forum starts for the shop only.
CREATE TABLE IF NOT EXISTS public.reading_forum_features (
  feature text PRIMARY KEY CHECK (feature IN ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules')),
  mode text NOT NULL DEFAULT 'admin' CHECK (mode IN ('off', 'admin', 'all')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.reading_forum_features (feature) VALUES ('types'), ('long_text'), ('drafts'), ('selected'), ('quotes'), ('rules')
ON CONFLICT (feature) DO NOTHING;

-- one row: the rules a member accepts before the first post. `required_version` rises when the shop asks for them again.
CREATE TABLE IF NOT EXISTS public.reading_forum_rules (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  version integer NOT NULL DEFAULT 1,
  required_version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
INSERT INTO public.reading_forum_rules (id, body) VALUES (true,
'بۇ يەر ئەدەبىيات ۋە بىلىم سۆھبىتى ئۈچۈن. شېئىر، ماقالە، ئوبزور، كۆز قاراش ۋە ئىجادىيىتىڭىزنى ئورتاقلىشىڭ.
بىر-بىرىڭلارنى ھۆرمەت قىلىڭ. ئەسەر توغرىسىدا پىكىر بېرىڭ، ئاپتورنىڭ ئۆزىگە ھۇجۇم قىلماڭ.
سىياسىي مەزمۇن يازماڭ.
گۇرۇھۋازلىق قىلماڭ. يۇرت، مەزھەپ ياكى گۇرۇھ ئايرىپ دەتالاش قوزغىماڭ.
ھاقارەت، مەسخىرە، تەھدىت ۋە ئۆچمەنلىك سۆزلىرىنى يازماڭ.
ئەدەپسىز ۋە زوراۋانلىق مەزمۇنى يازماڭ.
باشقىلارنىڭ ئەسىرىنى ئۆزىڭىزنىڭ قىلىپ كۆرسەتمەڭ. نەقىل ئالسىڭىز مەنبەسىنى يېزىڭ.
باشقىلارنىڭ تېلېفون، ئادرېس قاتارلىق شەخسىي ئۇچۇرىنى تارقاتماڭ.
ئېلان ۋە ئۇلىنىش (تور ئادرېسى) قويماڭ.
قائىدىگە خىلاپ يازما ۋە ئىنكاس يوشۇرۇلىدۇ ياكى ئۆچۈرۈلىدۇ. قائىدە بۇزغان ئەزانىڭ يېزىشى 7 كۈن، 30 كۈن ياكى مەڭگۈ توختىتىلىدۇ.
ناچار مەزمۇن كۆرسىڭىز «ئەرز قىلىش» نى بېسىڭ.')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.reading_forum_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_forum_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reading_forum_features, public.reading_forum_rules FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- new columns and allowed values

ALTER TABLE public.reading_member_profiles ADD COLUMN IF NOT EXISTS rules_version integer;
-- empty: the ban has no end
ALTER TABLE public.reading_comment_bans ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.reading_reports ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300);
ALTER TABLE public.reading_comment_reports ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300);
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS hidden_by_admin boolean NOT NULL DEFAULT false;
ALTER TABLE public.reading_post_replies ADD COLUMN IF NOT EXISTS hidden_by_admin boolean NOT NULL DEFAULT false;

ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_reason_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_reason_check
  CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked', 'political', 'factional', 'insult'));
ALTER TABLE public.reading_comment_reports DROP CONSTRAINT IF EXISTS reading_comment_reports_reason_check;
ALTER TABLE public.reading_comment_reports ADD CONSTRAINT reading_comment_reports_reason_check
  CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked', 'political', 'factional', 'insult'));
ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_status_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_status_check CHECK (status IN ('open', 'removed', 'banned', 'dismissed', 'hidden'));
ALTER TABLE public.reading_comment_reports DROP CONSTRAINT IF EXISTS reading_comment_reports_status_check;
ALTER TABLE public.reading_comment_reports ADD CONSTRAINT reading_comment_reports_status_check CHECK (status IN ('open', 'removed', 'banned', 'dismissed', 'hidden'));
ALTER TABLE public.reading_comments DROP CONSTRAINT IF EXISTS reading_comments_status_check;
ALTER TABLE public.reading_comments ADD CONSTRAINT reading_comments_status_check CHECK (status IN ('visible', 'removed', 'hidden'));

-- ---------------------------------------------------------------- helpers

CREATE OR REPLACE FUNCTION private.reading_is_banned(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = p_user AND (b.expires_at IS NULL OR b.expires_at > clock_timestamp()))
$$;

-- whether one switched part of the forum is there for this person
CREATE OR REPLACE FUNCTION private.reading_feature(p_feature text, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT f.mode = 'all' OR (f.mode = 'admin' AND EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user))
    FROM public.reading_forum_features f WHERE f.feature = p_feature), false)
$$;

CREATE OR REPLACE FUNCTION private.reading_may_post(p_user uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF private.reading_is_banned(p_user) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = p_user AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL
      AND (NOT private.reading_feature('rules', p_user) OR coalesce(m.rules_version, 0) >= (SELECT r.required_version FROM public.reading_forum_rules r))) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
END
$$;

-- ---------------------------------------------------------------- what the app asks first

CREATE OR REPLACE FUNCTION public.reading_forum_config()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := auth.uid(); v_rules public.reading_forum_rules; v_ban jsonb;
BEGIN
  SELECT * INTO v_rules FROM public.reading_forum_rules;
  SELECT jsonb_build_object('until', b.expires_at) INTO v_ban FROM public.reading_comment_bans b
   WHERE b.user_id = v_uid AND (b.expires_at IS NULL OR b.expires_at > clock_timestamp());
  RETURN jsonb_build_object(
    'features', (SELECT jsonb_object_agg(f.feature, private.reading_feature(f.feature, v_uid)) FROM public.reading_forum_features f),
    'rules', jsonb_build_object('body', v_rules.body, 'version', v_rules.version,
      'accepted', coalesce((SELECT m.rules_accepted_at IS NOT NULL AND coalesce(m.rules_version, 0) >= v_rules.required_version
        FROM public.reading_member_profiles m WHERE m.user_id = v_uid), false)),
    'ban', v_ban);
END
$$;

-- an older copy of the app sends only the name; it counts as accepted, so that nobody is left unable to post
DROP FUNCTION IF EXISTS public.reading_rules_accept(text);
CREATE OR REPLACE FUNCTION public.reading_rules_accept(p_display_name text, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name); v_version integer;
BEGIN
  SELECT least(coalesce(p_version, r.version), r.version) INTO v_version FROM public.reading_forum_rules r;
  INSERT INTO public.reading_member_profiles AS m (user_id, display_name, rules_accepted_at, rules_version) VALUES (v_uid, v_name, now(), v_version)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, rules_accepted_at = coalesce(m.rules_accepted_at, now()),
    rules_version = greatest(coalesce(m.rules_version, 0), excluded.rules_version), updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

-- ---------------------------------------------------------------- reporting

DROP FUNCTION IF EXISTS private.reading_report_add(uuid, text, uuid, uuid, text, text);
CREATE OR REPLACE FUNCTION private.reading_report_add(p_reporter uuid, p_type text, p_target uuid, p_author uuid, p_snapshot text, p_reason text, p_note text DEFAULT '')
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.reporter_id = p_reporter AND r.target_type = p_type AND r.target_id = p_target
             AND r.status = 'open') THEN RETURN false; END IF;
  IF (SELECT count(*) FROM public.reading_reports r WHERE r.reporter_id = p_reporter AND r.created_at > now() - interval '24 hours') >= 30 THEN
    RAISE EXCEPTION 'Daily report limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_reports (reporter_id, target_type, target_id, author_id, author_name, snapshot, reason, note)
  VALUES (p_reporter, p_type, p_target, p_author, private.reading_name(p_author), p_snapshot, p_reason, coalesce(p_note, ''));
  RETURN true;
END
$$;

DROP FUNCTION IF EXISTS public.reading_report(text, uuid, text);
CREATE OR REPLACE FUNCTION public.reading_report(p_type text, p_target uuid, p_reason text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_author uuid; v_text text; v_target uuid := p_target; v_new boolean;
  v_note text := CASE WHEN p_reason = 'other' THEN left(btrim(coalesce(p_note, ''), E' \t\r\n'), 300) ELSE '' END;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('political', 'factional', 'insult', 'other', 'spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy') THEN
    RAISE EXCEPTION 'Invalid report reason' USING errcode = '22023';
  END IF;
  IF private.reading_is_banned(v_uid) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
  PERFORM pg_advisory_xact_lock(88169, hashtext(v_uid::text));
  -- two reports of one text at the same moment must see each other
  PERFORM pg_advisory_xact_lock(88177, hashtext(p_target::text));
  IF p_type = 'post' THEN
    SELECT user_id, CASE WHEN title = '' THEN body ELSE title || E'\n' || body END INTO v_author, v_text
      FROM public.reading_posts WHERE id = p_target AND status = 'visible';
  ELSIF p_type = 'reply' THEN
    SELECT user_id, body INTO v_author, v_text FROM public.reading_post_replies WHERE id = p_target AND status = 'visible';
  ELSIF p_type = 'member' THEN
    SELECT m.user_id, coalesce(m.display_name, '') || E'\n' || m.bio INTO v_author, v_text FROM public.reading_member_profiles m WHERE m.member_key = p_target;
  ELSE
    RAISE EXCEPTION 'Invalid target' USING errcode = '22023';
  END IF;
  IF v_author IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF v_author = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  -- a member report is about the person, so it is filed under the account
  IF p_type = 'member' THEN v_target := v_author; END IF;
  v_new := private.reading_report_add(v_uid, p_type, v_target, v_author, v_text, p_reason, v_note);
  IF v_new THEN PERFORM private.reading_auto_hide(p_type, v_target); END IF;
  RETURN jsonb_build_object('result', CASE WHEN v_new THEN 'created' ELSE 'duplicate' END);
END
$$;

DROP FUNCTION IF EXISTS public.reading_comment_report(uuid, text);
CREATE OR REPLACE FUNCTION public.reading_comment_report(p_comment_id uuid, p_reason text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); c public.reading_comments;
  v_note text := CASE WHEN p_reason = 'other' THEN left(btrim(coalesce(p_note, ''), E' \t\r\n'), 300) ELSE '' END;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('political', 'factional', 'insult', 'other', 'spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy') THEN
    RAISE EXCEPTION 'Invalid report reason' USING errcode = '22023';
  END IF;
  IF private.reading_is_banned(v_uid) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
  PERFORM pg_advisory_xact_lock(88169, hashtext(v_uid::text));
  SELECT * INTO c FROM public.reading_comments x WHERE x.id = p_comment_id AND x.status = 'visible';
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
  IF c.user_id = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.comment_id = c.id) THEN
    RETURN jsonb_build_object('result', 'duplicate');
  END IF;
  IF (SELECT count(*) FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.created_at > now() - interval '24 hours') >= 30 THEN
    RAISE EXCEPTION 'Daily report limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_id, author_name, edition_key, snapshot, reason, note)
  VALUES (v_uid, c.id, c.user_id, private.reading_name(c.user_id), c.edition_key, c.body, p_reason, v_note);
  RETURN jsonb_build_object('result', 'created');
END
$$;

-- ---------------------------------------------------------------- one-line changes to existing functions

-- Changes exactly the given text of a function's own source and stops if it is not there, so nothing else in it moves.
CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 178A: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- the ban check, where it was written out
SELECT pg_temp.patch('public.reading_avatar_upload_ok(text)',
  'EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = auth.uid())', 'private.reading_is_banned(auth.uid())');
SELECT pg_temp.patch('public.reading_post_like_set(uuid,boolean)',
  'EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid)', 'private.reading_is_banned(v_uid)');
SELECT pg_temp.patch('public.reading_reply_like_set(uuid,boolean)',
  'EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid)', 'private.reading_is_banned(v_uid)');
-- the older admin page, until it is reloaded, keeps working
SELECT pg_temp.patch('public.reading_admin_reports(boolean)',
  'EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id)', 'private.reading_is_banned(r.author_id)');
-- its ban also turns a ban with an end into one without; showing a text again forgets who hid it
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  'VALUES (v_author, v_name, v_admin) ON CONFLICT DO NOTHING;', 'VALUES (v_author, v_name, v_admin) ON CONFLICT (user_id) DO UPDATE SET expires_at = NULL, created_by = excluded.created_by;');
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  'UPDATE public.reading_posts SET status = ''visible'' WHERE', 'UPDATE public.reading_posts SET status = ''visible'', hidden_by_admin = false WHERE');
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  'UPDATE public.reading_post_replies SET status = ''visible'' WHERE', 'UPDATE public.reading_post_replies SET status = ''visible'', hidden_by_admin = false WHERE');
-- the writer of a hidden text is told when it was the shop that hid it
SELECT pg_temp.patch('private.reading_post_json(public.reading_posts,uuid)',
  '''hidden'', p.status = ''hidden'',', '''hidden'', p.status = ''hidden'', ''hiddenByAdmin'', p.status = ''hidden'' AND p.hidden_by_admin,');
SELECT pg_temp.patch('private.reading_reply_json(public.reading_post_replies,uuid,uuid)',
  '''hidden'', r.status = ''hidden'',', '''hidden'', r.status = ''hidden'', ''hiddenByAdmin'', r.status = ''hidden'' AND r.hidden_by_admin,');

-- ---------------------------------------------------------------- admin

-- one card for each reported post, reply, comment or member, with everyone who reported it
CREATE OR REPLACE FUNCTION public.reading_admin_report_cards(p_open boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(card ORDER BY at DESC) FROM (
    WITH r AS (
      SELECT x.id, x.target_type AS kind, x.target_id AS target, x.reporter_id, x.author_id, x.author_name, x.snapshot, x.reason, x.note, x.status,
             x.created_at, x.resolved_at, NULL::text AS edition_key
        FROM public.reading_reports x WHERE (x.status = 'open') = coalesce(p_open, true)
      UNION ALL
      SELECT x.id, 'comment', coalesce(x.comment_id, x.id), x.reporter_id, x.author_id, x.author_name, x.snapshot, x.reason, x.note, x.status,
             x.created_at, x.resolved_at, x.edition_key
        FROM public.reading_comment_reports x WHERE (x.status = 'open') = coalesce(p_open, true)
    ), g AS (
      SELECT kind, target, max(created_at) AS at,
        (array_agg(id ORDER BY created_at DESC))[1] AS report_id,
        (array_agg(author_id ORDER BY created_at DESC))[1] AS author_id,
        (array_agg(author_name ORDER BY created_at DESC))[1] AS author_name,
        (array_agg(snapshot ORDER BY created_at DESC))[1] AS snapshot,
        (array_agg(status ORDER BY resolved_at DESC NULLS LAST, created_at DESC))[1] AS status,
        (array_agg(edition_key ORDER BY created_at DESC))[1] AS edition_key,
        jsonb_agg(jsonb_build_object('reason', reason, 'note', note, 'createdAt', created_at,
          'reporter', CASE WHEN reporter_id IS NULL THEN NULL ELSE private.reading_name(reporter_id) END) ORDER BY created_at DESC) AS reasons
        FROM r GROUP BY kind, target
    )
    SELECT g.at, jsonb_build_object('kind', g.kind, 'target', g.target, 'reportId', g.report_id, 'author', g.author_name,
      'body', g.snapshot, 'status', g.status, 'createdAt', g.at, 'reasons', g.reasons,
      'title', CASE g.kind WHEN 'post' THEN 'سۆھبەت يازمىسى' WHEN 'reply' THEN 'سۆھبەت ئىنكاسى' WHEN 'member' THEN 'ئەزا بېتى'
        ELSE coalesce((SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = g.edition_key), g.edition_key) END,
      'exists', CASE g.kind
          WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = g.target AND p.status IN ('visible', 'hidden'))
          WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = g.target AND p.status IN ('visible', 'hidden'))
          WHEN 'comment' THEN EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = g.target AND c.status IN ('visible', 'hidden'))
          ELSE g.author_id IS NOT NULL END,
      'hidden', CASE g.kind
          WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = g.target AND p.status = 'hidden')
          WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = g.target AND p.status = 'hidden')
          WHEN 'comment' THEN EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = g.target AND c.status = 'hidden')
          ELSE false END,
      'image', CASE WHEN g.kind = 'post' THEN (SELECT p.image_path FROM public.reading_posts p WHERE p.id = g.target AND p.status <> 'removed') END,
      'photo', CASE WHEN g.kind = 'member' THEN (SELECT m.photo_path FROM public.reading_member_profiles m WHERE m.user_id = g.author_id) END,
      'hasBio', g.kind = 'member' AND EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = g.author_id AND m.bio <> ''),
      'authorExists', g.author_id IS NOT NULL,
      'banned', (SELECT jsonb_build_object('until', b.expires_at) FROM public.reading_comment_bans b
                  WHERE b.user_id = g.author_id AND (b.expires_at IS NULL OR b.expires_at > clock_timestamp()))) AS card
    FROM g ORDER BY g.at DESC LIMIT 100) x), '[]'::jsonb);
END
$$;

-- hide, delete, or «مەسىلە يوق» (show it again and close its reports). Works with or without a report.
CREATE OR REPLACE FUNCTION public.reading_admin_moderate(p_kind text, p_target uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_status text; v_found integer := 0; v_closed integer := 0;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('post', 'reply', 'comment', 'member') OR p_target IS NULL
     OR p_action IS NULL OR p_action NOT IN ('hide', 'delete', 'ok') OR (p_kind = 'member' AND p_action <> 'ok') THEN
    RAISE EXCEPTION 'Invalid action' USING errcode = '22023';
  END IF;
  v_status := CASE p_action WHEN 'hide' THEN 'hidden' WHEN 'delete' THEN 'removed' ELSE 'dismissed' END;
  IF p_kind = 'post' THEN
    IF p_action = 'hide' THEN UPDATE public.reading_posts SET status = 'hidden', hidden_by_admin = true WHERE id = p_target AND status IN ('visible', 'hidden');
    ELSIF p_action = 'delete' THEN UPDATE public.reading_posts SET status = 'removed' WHERE id = p_target AND status <> 'removed';
    ELSE UPDATE public.reading_posts SET status = 'visible', hidden_by_admin = false WHERE id = p_target AND status = 'hidden';
    END IF;
    GET DIAGNOSTICS v_found = ROW_COUNT;
  ELSIF p_kind = 'reply' THEN
    IF p_action = 'hide' THEN UPDATE public.reading_post_replies SET status = 'hidden', hidden_by_admin = true WHERE id = p_target AND status IN ('visible', 'hidden');
    ELSIF p_action = 'delete' THEN UPDATE public.reading_post_replies SET status = 'removed' WHERE id = p_target AND status <> 'removed';
    ELSE UPDATE public.reading_post_replies SET status = 'visible', hidden_by_admin = false WHERE id = p_target AND status = 'hidden';
    END IF;
    GET DIAGNOSTICS v_found = ROW_COUNT;
    IF p_action <> 'ok' THEN UPDATE public.reading_posts SET helpful_reply_id = NULL WHERE helpful_reply_id = p_target; END IF;
  ELSIF p_kind = 'comment' THEN
    IF p_action = 'hide' THEN UPDATE public.reading_comments SET status = 'hidden' WHERE id = p_target AND status IN ('visible', 'hidden');
    ELSIF p_action = 'delete' THEN UPDATE public.reading_comments SET status = 'removed' WHERE id = p_target AND status <> 'removed';
    ELSE UPDATE public.reading_comments SET status = 'visible' WHERE id = p_target AND status = 'hidden';
    END IF;
    GET DIAGNOSTICS v_found = ROW_COUNT;
  END IF;
  IF p_kind = 'comment' THEN
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (comment_id = p_target OR id = p_target);
  ELSE
    UPDATE public.reading_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND target_type = p_kind AND target_id = p_target;
  END IF;
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  RETURN jsonb_build_object('result', CASE WHEN v_found + v_closed = 0 THEN 'stale' ELSE v_status END);
END
$$;

-- ban whoever wrote it, for 7 days, 30 days or (p_days empty) for good; the text itself is removed
CREATE OR REPLACE FUNCTION public.reading_admin_ban(p_kind text, p_target uuid, p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_author uuid; v_name text; v_until timestamptz;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('post', 'reply', 'comment', 'member') OR p_target IS NULL OR (p_days IS NOT NULL AND p_days NOT IN (7, 30)) THEN
    RAISE EXCEPTION 'Invalid ban' USING errcode = '22023';
  END IF;
  IF p_kind = 'post' THEN SELECT user_id INTO v_author FROM public.reading_posts WHERE id = p_target;
  ELSIF p_kind = 'reply' THEN SELECT user_id INTO v_author FROM public.reading_post_replies WHERE id = p_target;
  ELSIF p_kind = 'comment' THEN
    SELECT user_id INTO v_author FROM public.reading_comments WHERE id = p_target;
    IF v_author IS NULL THEN SELECT author_id INTO v_author FROM public.reading_comment_reports WHERE comment_id = p_target OR id = p_target LIMIT 1; END IF;
  ELSE
    SELECT author_id INTO v_author FROM public.reading_reports WHERE target_type = 'member' AND target_id = p_target LIMIT 1;
  END IF;
  IF v_author IS NULL THEN RETURN jsonb_build_object('result', 'no_author'); END IF;
  IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = v_author) THEN RETURN jsonb_build_object('result', 'protected'); END IF;
  v_name := private.reading_name(v_author);
  v_until := CASE WHEN p_days IS NULL THEN NULL ELSE clock_timestamp() + make_interval(days => p_days) END;
  INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, expires_at) VALUES (v_author, v_name, v_admin, v_until)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, created_by = excluded.created_by, expires_at = excluded.expires_at, created_at = now();
  IF p_kind <> 'member' THEN PERFORM public.reading_admin_moderate(p_kind, p_target, 'delete'); END IF;
  IF p_kind = 'comment' THEN
    UPDATE public.reading_comment_reports SET status = 'banned', resolved_at = now(), resolved_by = v_admin
     WHERE (comment_id = p_target OR id = p_target) AND status IN ('open', 'removed');
  ELSE
    UPDATE public.reading_reports SET status = 'banned', resolved_at = now(), resolved_by = v_admin
     WHERE target_type = p_kind AND target_id = p_target AND status IN ('open', 'removed');
  END IF;
  RETURN jsonb_build_object('result', 'banned', 'until', v_until);
END
$$;

-- only bans that are still running
CREATE OR REPLACE FUNCTION public.reading_admin_bans()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('userId', b.user_id, 'name', b.display_name, 'createdAt', b.created_at, 'until', b.expires_at) ORDER BY b.created_at DESC)
    FROM public.reading_comment_bans b WHERE b.expires_at IS NULL OR b.expires_at > clock_timestamp()), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_forum_settings()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object(
    'features', (SELECT jsonb_object_agg(f.feature, f.mode) FROM public.reading_forum_features f),
    'rules', (SELECT jsonb_build_object('body', r.body, 'version', r.version, 'updatedAt', r.updated_at) FROM public.reading_forum_rules r));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_feature_set(p_feature text, p_mode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public._reading_require_admin();
  IF p_mode IS NULL OR p_mode NOT IN ('off', 'admin', 'all') THEN RAISE EXCEPTION 'Invalid mode' USING errcode = '22023'; END IF;
  UPDATE public.reading_forum_features SET mode = p_mode, updated_at = now() WHERE feature = p_feature;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown switch' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- `p_ask_again` true: everyone accepts the new text once more before the next post
CREATE OR REPLACE FUNCTION public.reading_admin_rules_save(p_body text, p_ask_again boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_body text := btrim(replace(coalesce(p_body, ''), E'\r', ''), E' \t\n'); v_version integer;
BEGIN
  IF char_length(v_body) < 1 OR char_length(v_body) > 20000 THEN RAISE EXCEPTION 'Rules are empty or too long' USING errcode = '22023'; END IF;
  UPDATE public.reading_forum_rules SET body = v_body, version = version + 1,
    required_version = CASE WHEN coalesce(p_ask_again, false) THEN version + 1 ELSE required_version END,
    updated_at = now(), updated_by = v_admin RETURNING version INTO v_version;
  RETURN jsonb_build_object('result', 'ok', 'version', v_version);
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_forum_config', 'reading_rules_accept', 'reading_report', 'reading_comment_report',
        'reading_admin_report_cards', 'reading_admin_moderate', 'reading_admin_ban', 'reading_admin_forum_settings',
        'reading_admin_feature_set', 'reading_admin_rules_save']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_is_banned', 'reading_feature', 'reading_report_add']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname = 'reading_forum_config' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
