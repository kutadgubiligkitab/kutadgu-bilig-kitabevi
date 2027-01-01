-- Stage 200: tidying of post pictures. The file of a deleted or removed post is taken away within about a minute.
-- The file of a hidden post gets a new name (done by the send-push function), and the post keeps its picture.
--
-- Then deploy the send-push function. Safe to run twice. Undo: STAGE200_POST_PICTURE_TIDY_ROLLBACK.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES ('private.reading_post_orphan_files()', 'bcb9b3ad9031b1c6f4c2b8f9c56a01e6'),
                                 ('private.reading_push_tick()', '8ef1bbb249d3c6efdfbccd571a37998c')) v(sig, known) LOOP
    IF (SELECT md5(prosrc) <> f.known AND position('reading_picture_changes' IN prosrc) = 0 FROM pg_proc WHERE oid = f.sig::regprocedure) THEN
      RAISE EXCEPTION 'Stage 200: % is not the version this was written for', f.sig;
    END IF;
  END LOOP;
END
$$;

-- what still has to happen to a file: new_path empty = remove it now, otherwise move it there
CREATE TABLE IF NOT EXISTS private.reading_picture_changes (
  old_path text PRIMARY KEY,
  new_path text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.reading_picture_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.reading_picture_changes FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.reading_post_picture_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.image_path IS NOT NULL THEN
      INSERT INTO private.reading_picture_changes (old_path) VALUES (OLD.image_path)
      ON CONFLICT (old_path) DO UPDATE SET new_path = NULL;
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.image_path IS NOT NULL AND (NEW.image_path IS DISTINCT FROM OLD.image_path OR (NEW.status = 'removed' AND OLD.status <> 'removed')) THEN
    -- the move itself changes the path too: that file is not to be removed
    IF NOT EXISTS (SELECT 1 FROM private.reading_picture_changes c WHERE c.old_path = OLD.image_path AND c.new_path = NEW.image_path) THEN
      INSERT INTO private.reading_picture_changes (old_path) VALUES (OLD.image_path)
      ON CONFLICT (old_path) DO UPDATE SET new_path = NULL;
    END IF;
  ELSIF NEW.status = 'hidden' AND OLD.status <> 'hidden' AND NEW.image_path IS NOT NULL THEN
    INSERT INTO private.reading_picture_changes AS c (old_path, new_path) VALUES (NEW.image_path, 'p/' || gen_random_uuid() || '.jpg')
    ON CONFLICT (old_path) DO UPDATE SET new_path = excluded.new_path WHERE c.new_path IS NULL;
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS reading_posts_picture ON public.reading_posts;
CREATE TRIGGER reading_posts_picture AFTER DELETE OR UPDATE OF status, image_path ON public.reading_posts
  FOR EACH ROW EXECUTE FUNCTION private.reading_post_picture_change();

CREATE OR REPLACE FUNCTION public.reading_sender_picture_moves()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('from', m.old_path, 'to', m.new_path)), '[]'::jsonb)
  FROM (SELECT old_path, new_path FROM private.reading_picture_changes WHERE new_path IS NOT NULL ORDER BY created_at LIMIT 20) m
$$;

-- records a move once the old name is gone from storage; until then the post keeps pointing at it
CREATE OR REPLACE FUNCTION public.reading_sender_picture_moved(p_from text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_new text;
BEGIN
  -- the post first, then its line: the same order as a post being deleted at the same moment
  PERFORM 1 FROM public.reading_posts WHERE image_path = p_from FOR UPDATE;
  SELECT new_path INTO v_new FROM private.reading_picture_changes WHERE old_path = p_from AND new_path IS NOT NULL FOR UPDATE;
  IF v_new IS NULL THEN RETURN 'gone'; END IF;
  IF EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-post-images' AND o.name = p_from) THEN RETURN 'pending'; END IF;
  UPDATE public.reading_post_images SET path = v_new WHERE path = p_from;
  UPDATE public.reading_posts SET image_path = v_new WHERE image_path = p_from;
  DELETE FROM private.reading_picture_changes WHERE old_path = p_from;
  RETURN 'done';
END
$$;

CREATE OR REPLACE FUNCTION private.reading_post_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-post-images'
    AND (o.created_at < now() - interval '1 hour'
         OR EXISTS (SELECT 1 FROM private.reading_picture_changes c WHERE c.old_path = o.name AND c.new_path IS NULL))
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = o.name AND p.status <> 'removed')
    AND NOT EXISTS (SELECT 1 FROM public.reading_book_requests q WHERE q.image_path = o.name)
    AND NOT EXISTS (SELECT 1 FROM private.reading_picture_changes c WHERE c.new_path IS NOT NULL AND o.name IN (c.old_path, c.new_path))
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
  DELETE FROM private.reading_picture_changes r WHERE r.new_path IS NULL
    AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-post-images' AND o.name = r.old_path);
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes')
     AND NOT EXISTS (SELECT 1 FROM private.reading_orphan_files())
     AND NOT EXISTS (SELECT 1 FROM private.reading_post_orphan_files())
     AND NOT EXISTS (SELECT 1 FROM private.reading_picture_changes WHERE new_path IS NOT NULL) THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$function$;

REVOKE ALL ON FUNCTION private.reading_post_picture_change() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_sender_picture_moves() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_sender_picture_moved(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_sender_picture_moves() TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_sender_picture_moved(text) TO service_role;

-- posts that are hidden already
INSERT INTO private.reading_picture_changes (old_path, new_path)
SELECT image_path, 'p/' || gen_random_uuid() || '.jpg' FROM public.reading_posts WHERE status = 'hidden' AND image_path IS NOT NULL
ON CONFLICT (old_path) DO NOTHING;

DO $$
DECLARE s text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.reading_posts'::regclass AND tgname = 'reading_posts_picture' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'Stage 200: the trigger is missing';
  END IF;
  FOREACH s IN ARRAY ARRAY['public.reading_sender_picture_moves()', 'public.reading_sender_picture_moved(text)'] LOOP
    IF has_function_privilege('anon', s, 'execute') OR has_function_privilege('authenticated', s, 'execute')
       OR NOT has_function_privilege('service_role', s, 'execute') THEN
      RAISE EXCEPTION 'Stage 200: the rights of % are not as expected', s;
    END IF;
  END LOOP;
  PERFORM private.reading_post_orphan_files();
END
$$;

COMMIT;
