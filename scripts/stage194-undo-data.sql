-- Saved (not rolled back) data for the undo test: notes, an edition that was removed and added again, reports,
-- notifications, a waiting follower, and three bans. Throwaway database only.
\set ON_ERROR_STOP 1
SELECT t.readers(80, 85);
SELECT t.follow(83, 80), t.follow(80, 83), t.follow(85, 80), t.token(80), t.token(83);
SELECT t.as_admin();
SELECT public.reading_admin_feature_set('notes', 'all');
INSERT INTO public.books (id, title, author) OVERRIDING SYSTEM VALUE VALUES (19480, 'Undo book', 'Author');
SELECT public.reading_admin_ensure_edition_for_book(19480);
SELECT t.put_out('bk-19480');
-- a note on the first edition of the book
SELECT t.note(80, 'bk-19480', 'p0001', 'all', 'from the first edition');
SELECT t.as_admin();
SELECT public.reading_admin_delete_edition((SELECT id FROM public.reading_editions WHERE edition_key = 'bk-19480'));
SELECT public.reading_admin_ensure_edition_for_book(19480);
SELECT t.put_out('bk-19480');
-- one on the same page of the second
SELECT t.note(80, 'bk-19480', 'p0001', 'all', 'from the second edition');
SELECT private.reading_note_tick();
SELECT t.note(80, 'bk-19480', 'p0002', 'all', 'still waiting for its followers');
SELECT t.note(81, 'dg-open', 'p0001', 'all', 'ban me'), t.note(82, 'dg-open', 'p0002', 'all', 'just a note');
INSERT INTO public.reading_posts (id, user_id, topic, body) VALUES (t.uid(9100), t.uid(80), 'free', 'undo post'), (t.uid(9101), t.uid(82), 'free', 'ban post');
SELECT t.as_user(83);
SELECT public.reading_report('post', t.uid(9100), 'spam'), public.reading_report('post', t.uid(9101), 'spam');
SELECT public.reading_report('note', id, 'spam') FROM public.reading_notes WHERE body IN ('from the second edition', 'ban me');
SELECT t.as_user(84); SELECT public.reading_report('note', id, 'spam') FROM public.reading_notes WHERE body = 'from the second edition';
SELECT t.as_user(85); SELECT public.reading_report('note', id, 'spam') FROM public.reading_notes WHERE body = 'from the second edition';
SELECT t.as_user(83); SELECT public.reading_follow_set(t.key(84), true);
SELECT t.as_admin();
-- reader 80: banned for good from the forum, then from a note. 81: only from a note. 82: only from the forum.
SELECT public.reading_admin_ban('post', t.uid(9100), NULL);
SELECT public.reading_admin_ban('note', (SELECT id FROM public.reading_notes WHERE body = 'from the second edition'), 7);
SELECT public.reading_admin_ban('note', (SELECT id FROM public.reading_notes WHERE body = 'ban me'), NULL);
SELECT public.reading_admin_ban('post', t.uid(9101), NULL);
SELECT t.check((SELECT count(*) FROM public.reading_notices WHERE data ? 'noteId') > 0 AND (SELECT count(*) FROM public.reading_reports WHERE target_type = 'note') >= 2
  AND (SELECT count(*) FROM public.reading_comment_bans) = 3 AND (SELECT count(*) FROM public.reading_note_fanout WHERE done_at IS NULL) >= 1, 'data in place');
