-- After both undo scripts have run on the data stage194-undo-data.sql saved.
\set ON_ERROR_STOP 1
SELECT t.check(to_regclass('public.reading_notes') IS NULL AND to_regclass('public.reading_note_fanout') IS NULL, 'the notes are gone');
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_reports WHERE target_type = 'note')
  AND EXISTS (SELECT 1 FROM public.reading_reports WHERE target_type = 'post' AND snapshot = 'undo post'), 'note reports go, forum reports stay');
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_notices WHERE kind = 'note' OR data ? 'noteId')
  AND EXISTS (SELECT 1 FROM public.reading_notices WHERE kind = 'follow'), 'note notifications go, others stay');
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE kind = 'note' OR data ? 'noteId'), 'and their messages');
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_comment_bans WHERE user_id = t.uid(81)), 'a ban given from a note is lifted');
SELECT t.check(EXISTS (SELECT 1 FROM public.reading_comment_bans WHERE user_id = t.uid(80) AND expires_at IS NULL AND display_name = 'Reader80'),
  'and the permanent ban it replaced is back');
SELECT t.check(EXISTS (SELECT 1 FROM public.reading_comment_bans WHERE user_id = t.uid(82)), 'a forum ban stays');
SELECT 'STAGE194 undo on saved data: PASS';
