-- Rollback of STAGE168_READING_COMMUNITY.sql. Removes only what that stage added. Everything members wrote or chose in
-- these new tables (comments, likes, reports, blocks, quotes, word list, bookmarks, progress, reading profiles, push
-- settings) is deleted with them. Existing tables, books, orders, payments and accounts are not touched.
-- Roll the website back first (its admin calls these functions), then run this, then delete the send-push function.
--
-- pg_net was not installed before Stage 168. It is removed here; if something else has started using it since, the DROP
-- EXTENSION line fails and can be left out.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'reading-push-tick';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS orders_push_shipped ON public.orders;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_comments_list', 'reading_comment_add', 'reading_comment_delete', 'reading_comment_report',
        'reading_comment_block', 'reading_my_blocks', 'reading_unblock', 'reading_like_set', 'reading_profile_get', 'reading_rules_accept',
        'reading_profile_save', 'reading_privacy_set', 'reading_book_state', 'reading_bookmark_set', 'reading_progress_save', 'reading_my_page',
        'reading_daily_quote', 'reading_push_register', 'reading_push_unregister', 'reading_push_settings_get', 'reading_push_settings_set',
        'reading_admin_community_counts', 'reading_admin_reports', 'reading_admin_resolve_report', 'reading_admin_bans', 'reading_admin_unban',
        'reading_admin_words', 'reading_admin_word_add', 'reading_admin_word_delete', 'reading_admin_quotes', 'reading_admin_quote_save',
        'reading_admin_quote_delete', 'reading_admin_new_book_preview', 'reading_admin_new_book_send', 'reading_admin_pickup_preview',
        'reading_admin_pickup_send', 'reading_sender_check', 'reading_sender_claim', 'reading_sender_finish', 'reading_sender_receipts',
        'reading_sender_receipts_done']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_member', 'reading_norm', 'reading_has_bad_word', 'reading_edition_public',
        'reading_name', 'reading_suggested_name', 'reading_profile_json', 'reading_check_name', 'reading_push_settings_json',
        'reading_push_order_shipped', 'reading_push_tick']))
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s', f.sig);
  END LOOP;
END
$$;

DROP TABLE IF EXISTS public.push_tickets, public.push_outbox, public.push_settings, public.push_tokens,
  public.reading_member_progress, public.reading_bookmarks, public.reading_quotes, public.reading_bad_words,
  public.reading_comment_bans, public.reading_blocks, public.reading_comment_reports, public.reading_likes,
  public.reading_comments, public.reading_member_profiles;
DROP TABLE IF EXISTS private.push_config;

DROP EXTENSION IF EXISTS pg_net;

NOTIFY pgrst, 'reload schema';

COMMIT;
