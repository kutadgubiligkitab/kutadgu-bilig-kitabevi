-- Undo of Stage 200: pictures are tidied as before. A file already moved stays at its new name, and its post keeps showing it.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE r record;
BEGIN
  IF to_regclass('private.reading_picture_changes') IS NOT NULL THEN
    -- a move done in storage but not yet recorded is recorded first
    FOR r IN SELECT old_path FROM private.reading_picture_changes WHERE new_path IS NOT NULL LOOP
      PERFORM public.reading_sender_picture_moved(r.old_path);
    END LOOP;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS reading_posts_picture ON public.reading_posts;

CREATE OR REPLACE FUNCTION private.reading_post_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-post-images' AND o.created_at < now() - interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = o.name AND p.status <> 'removed')
    AND NOT EXISTS (SELECT 1 FROM public.reading_book_requests q WHERE q.image_path = o.name)
  LIMIT 100
$function$;

CREATE OR REPLACE FUNCTION private.reading_push_tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE c private.push_config;
BEGIN
  DELETE FROM public.push_outbox WHERE status IN ('sent', 'skipped', 'failed') AND done_at < now() - interval '30 days' AND kind <> 'new_book';
  DELETE FROM public.reading_comment_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes')
     AND NOT EXISTS (SELECT 1 FROM private.reading_orphan_files())
     AND NOT EXISTS (SELECT 1 FROM private.reading_post_orphan_files()) THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$function$;

DROP FUNCTION IF EXISTS private.reading_post_picture_change();
DROP FUNCTION IF EXISTS public.reading_sender_picture_moves();
DROP FUNCTION IF EXISTS public.reading_sender_picture_moved(text);
DROP TABLE IF EXISTS private.reading_picture_changes;

COMMIT;
