-- Undoes Stage 193. Removes only what that stage added. What is lost: ALL readers' notes, the reports about them,
-- their notifications, and every reader's choice for the note notification. A ban given from a note is lifted and
-- an earlier ban it replaced is put back. After Stage 194, run its undo first. Safe to run twice.

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.reading_note_fanout') IS NOT NULL THEN RAISE EXCEPTION 'Run STAGE194_READER_NOTES_FIXES_ROLLBACK.sql first'; END IF;
END $$;

-- Puts one phrase of an existing function back. Does nothing if the stage's phrase is not there.
CREATE OR REPLACE FUNCTION pg_temp.unpatch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) = 0 THEN RETURN; END IF;
  EXECUTE replace(v_def, p_new, p_old);
END
$$;

SELECT pg_temp.unpatch('public.reading_report(text,uuid,text,text)', 'ELSIF p_type = ''member'' THEN',
  'ELSIF p_type = ''note'' THEN
    SELECT n.user_id, n.body INTO v_author, v_text FROM public.reading_notes n
     WHERE n.id = p_target AND n.status = ''visible'' AND private.reading_feature(''notes'', v_uid)
       AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key);
  ELSIF p_type = ''member'' THEN');
SELECT pg_temp.unpatch('private.reading_auto_hide(text,uuid)', 'IF p_type NOT IN (''post'', ''reply'') THEN RETURN; END IF;',
  'IF p_type = ''note'' THEN PERFORM private.reading_note_auto_hide(p_target); RETURN; END IF;
  IF p_type NOT IN (''post'', ''reply'') THEN RETURN; END IF;');
SELECT pg_temp.unpatch('public.reading_admin_report_cards(boolean)', '''title'', CASE g.kind',
  '''title'', CASE g.kind WHEN ''note'' THEN (SELECT n.book_title FROM public.reading_notes n WHERE n.id = g.target)');
SELECT pg_temp.unpatch('public.reading_admin_report_cards(boolean)', '''exists'', CASE g.kind',
  '''exists'', CASE g.kind WHEN ''note'' THEN EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = g.target AND n.status IN (''visible'', ''hidden''))');
SELECT pg_temp.unpatch('public.reading_admin_report_cards(boolean)', '''hidden'', CASE g.kind',
  '''hidden'', CASE g.kind WHEN ''note'' THEN EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = g.target AND n.status = ''hidden'')');
SELECT pg_temp.unpatch('public.reading_admin_reports(boolean)', 'FROM public.reading_reports r WHERE (r.status = ''open'') = coalesce(p_open, true)',
  'FROM public.reading_reports r WHERE (r.status = ''open'') = coalesce(p_open, true) AND r.target_type <> ''note''');
SELECT pg_temp.unpatch('public.reading_admin_moderate(text,uuid,text)', 'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'')',
  'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'', ''note'')');
SELECT pg_temp.unpatch('public.reading_admin_moderate(text,uuid,text)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN v_found := private.reading_note_moderate(p_target, p_action);
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.unpatch('public.reading_admin_ban(text,uuid,integer)', 'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'')',
  'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'', ''note'')');
SELECT pg_temp.unpatch('public.reading_admin_ban(text,uuid,integer)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN SELECT author_id INTO v_author FROM public.reading_reports WHERE target_type = ''note'' AND target_id = p_target LIMIT 1;
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.unpatch('public.reading_admin_text(text,uuid)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN v := private.reading_note_admin_text(p_target);
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.unpatch('public.reading_admin_text(text,uuid)', 'p_kind IN (''post'', ''reply'', ''member'')', 'p_kind IN (''post'', ''reply'', ''member'', ''note'')');
SELECT pg_temp.unpatch('public.reading_admin_resolve_report(uuid,text)',
  'IF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''removed''',
  'IF s.target_type = ''note'' THEN UPDATE public.reading_notes SET status = ''removed'' WHERE id = s.target_id;
      ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''removed''');
SELECT pg_temp.unpatch('public.reading_admin_resolve_report(uuid,text)',
  'ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''visible''',
  'ELSIF s.target_type = ''note'' THEN UPDATE public.reading_notes SET status = ''visible'', hidden_by_admin = false WHERE id = s.target_id AND status = ''hidden'';
    ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''visible''');
SELECT pg_temp.unpatch('private.reading_notify(uuid,uuid,text,text,text,jsonb,text)', 'WHEN ''follow'' THEN s.new_follower ELSE',
  'WHEN ''follow'' THEN s.new_follower WHEN ''note'' THEN s.note ELSE');
SELECT pg_temp.unpatch('public.reading_sender_claim()', 'WHEN ''post_hidden'' THEN true',
  'WHEN ''post_hidden'' THEN true WHEN ''note'' THEN coalesce(s.note, true)');
SELECT pg_temp.unpatch('public.reading_sender_claim()', 'NOT private.reading_blocked(t.user_id, o.actor_id))',
  'NOT private.reading_blocked(t.user_id, o.actor_id))
      AND (o.kind <> ''note'' OR private.reading_note_notice_ok(t.user_id, o.data))');
SELECT pg_temp.unpatch('public.reading_bell_list(text,boolean,timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT id FROM hidden))',
  'n.actor_id NOT IN (SELECT id FROM hidden))
      AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.unpatch('public.reading_notices_list(timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT id FROM hidden))',
  'n.actor_id NOT IN (SELECT id FROM hidden))
      AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.unpatch('public.reading_notices_list(timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT private.reading_hidden(v_uid)))',
  'n.actor_id NOT IN (SELECT private.reading_hidden(v_uid)))
               AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.unpatch('public.reading_notify_settings_get()', '''postLike'', coalesce(s.post_like, true)',
  '''postLike'', coalesce(s.post_like, true), ''note'', coalesce(s.note, true)');
SELECT pg_temp.unpatch('public.reading_notify_settings_set(jsonb)', 'post_like = coalesce((v->>''postLike'')::boolean, post_like),',
  'post_like = coalesce((v->>''postLike'')::boolean, post_like), note = coalesce((v->>''note'')::boolean, note),');

-- What the Stage 194 undo keeps. A ban given from a note goes with the notes; a ban it had replaced comes back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reading_comment_bans' AND column_name = 'source') THEN
    UPDATE public.reading_comment_bans b SET display_name = b.before_note->>'display_name',
        created_at = (b.before_note->>'created_at')::timestamptz,
        created_by = (SELECT u.id FROM auth.users u WHERE u.id = (b.before_note->>'created_by')::uuid),
        expires_at = (b.before_note->>'expires_at')::timestamptz,
        source = b.before_note->>'source'
     WHERE b.source = 'note' AND b.before_note IS NOT NULL;
    DELETE FROM public.reading_comment_bans WHERE source = 'note';
  END IF;
END
$$;
SELECT pg_temp.unpatch('public.reading_admin_ban(text,uuid,integer)',
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, expires_at) VALUES (v_author, v_name, v_admin, v_until)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, created_by = excluded.created_by, expires_at = excluded.expires_at, created_at = now();$p$,
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, expires_at, source) VALUES (v_author, v_name, v_admin, v_until, p_kind)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, created_by = excluded.created_by, expires_at = excluded.expires_at, created_at = now(), source = excluded.source;$p$);
SELECT pg_temp.unpatch('public.reading_admin_resolve_report(uuid,text)',
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (v_author, v_name, v_admin) ON CONFLICT (user_id) DO UPDATE SET expires_at = NULL, created_by = excluded.created_by;$p$,
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, source) VALUES (v_author, v_name, v_admin, CASE WHEN v_social THEN s.target_type ELSE 'comment' END) ON CONFLICT (user_id) DO UPDATE SET expires_at = NULL, created_by = excluded.created_by, source = excluded.source;$p$);
DROP TRIGGER IF EXISTS reading_comment_bans_keep_previous ON public.reading_comment_bans;
DROP FUNCTION IF EXISTS private.reading_ban_keep_previous();
ALTER TABLE public.reading_comment_bans DROP COLUMN IF EXISTS source;
ALTER TABLE public.reading_comment_bans DROP COLUMN IF EXISTS before_note;
DROP TRIGGER IF EXISTS reading_reports_forget_note ON public.reading_reports;
DROP FUNCTION IF EXISTS private.reading_report_forget_note();
DROP FUNCTION IF EXISTS public.reading_admin_report_text(uuid);

DROP FUNCTION IF EXISTS public.reading_note_save(uuid, text, text, integer, text, text);
DROP FUNCTION IF EXISTS public.reading_note_delete(uuid);
DROP FUNCTION IF EXISTS public.reading_note_get(uuid);
DROP FUNCTION IF EXISTS public.reading_note_marks(text);
DROP FUNCTION IF EXISTS public.reading_notes_books(uuid);
DROP FUNCTION IF EXISTS public.reading_notes_list(text, uuid, integer, integer);

DELETE FROM public.reading_reports WHERE target_type = 'note';
DELETE FROM public.reading_notices WHERE kind = 'note' OR data ? 'noteId';
DELETE FROM public.push_outbox WHERE kind = 'note' OR data ? 'noteId';
DELETE FROM public.reading_forum_features WHERE feature = 'notes';

ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_target_type_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_target_type_check CHECK (target_type IN ('post', 'reply', 'member'));
ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check CHECK (kind IN
  ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like', 'request_added'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check CHECK (kind IN
  ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like', 'request_added'));
ALTER TABLE public.push_settings DROP COLUMN IF EXISTS note;
ALTER TABLE public.reading_forum_features DROP CONSTRAINT IF EXISTS reading_forum_features_feature_check;
ALTER TABLE public.reading_forum_features ADD CONSTRAINT reading_forum_features_feature_check CHECK (feature IN
  ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules', 'style', 'requests'));

-- the table's policy uses the rule, so the table goes first
DROP FUNCTION IF EXISTS private.reading_note_json(public.reading_notes, uuid, boolean);
DROP FUNCTION IF EXISTS private.reading_note_announce(public.reading_notes);
DROP TABLE IF EXISTS public.reading_note_announced;
DROP TABLE IF EXISTS public.reading_notes;
DROP FUNCTION IF EXISTS private.reading_note_visible(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS private.reading_note_notice_ok(uuid, jsonb);
DROP FUNCTION IF EXISTS private.reading_note_auto_hide(uuid);
DROP FUNCTION IF EXISTS private.reading_note_moderate(uuid, text);
DROP FUNCTION IF EXISTS private.reading_note_admin_text(uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
