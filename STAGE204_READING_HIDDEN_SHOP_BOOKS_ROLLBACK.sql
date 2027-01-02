-- Rollback of STAGE 204: puts the nine functions back as they were before it (hidden shop books show through them again),
-- removes the one-copy trigger and the admin's list of reserved shop books, and links bk-455 to shop book 455 again. It
-- stops, changing nothing at all, if bk-455 or shop book 455 is not exactly as Stage 204 left them. Roll STAGE205 and the
-- website back first if they are out.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public._reading_meta(public.reading_editions)', 'd01b739bb7c32072fc5fdf92aeaad19c', '761a4ac196bea7a9a7884c9b1bbaee92'),
      ('public.reading_public_editions()', 'd538c2530bf2471e7e11820542d10119', '1ea3a69ce22214d0c82c2a85b248497e'),
      ('public.search_reading_books(text)', '5028cb2c7d2c285f9de82964c4bc72af', '476713e7caffbe5a8fca4dd416f2c121'),
      ('private.reading_edition_authors(public.reading_editions)', '0c0fe84aae08fdd4daf3a3cfb33828ea', 'bfb3e29402071fd068738718e23681c5'),
      ('private.reading_note_visible(uuid,uuid,text,text,uuid)', '477f066dcd38a2d354d02e9443901ac8', 'f6ea880eb544de4a578d69bae374bc5d'),
      ('public.reading_notes_books(uuid)', '81becdcb9901c6771301ef2cfe73df9c', '56571e88fe42ab882dfcd5be5dd2cb90'),
      ('private.reading_shelf_refresh()', 'ae6cca9a5f17c79ad21fea4b613b1213', '0869a4b27bab7741ff2b6f0b29caec9c'),
      ('public.reading_shelf_marks()', 'dba6ca5d184bff6130617ae8d187012c', '9626082710fe609cebc9d858d01322e6'),
      ('public.reading_kids_shelf()', 'e2f8d20bdfd62e8fa9ccb097127a531a', 'a100110183cce8deaf9ed65c3cb1f309')
  ) AS t(fn, expected, already)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.fn::regprocedure) NOT IN (r.expected, r.already) THEN
      RAISE EXCEPTION 'STAGE204 rollback: % changed since Stage 204; stop and compare first', r.fn;
    END IF;
  END LOOP;
END
$guard$;

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition reading_editions)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        -- the shop image wins; then the generated cover; then (as for digital editions) the first page of the PUBLISHED version
        'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                          nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition),
                          (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                           FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                           WHERE v.id = p_edition.published_version_id)), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    -- Stage 203: a linked reading book shows the shop's title and author, as a shop-book edition does
    ELSE jsonb_build_object('title', coalesce((SELECT btrim(s.title) FROM public.books s WHERE s.id = p_edition.book_id AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL), btrim(p_edition.title)),
      'author', btrim(coalesce((SELECT coalesce(s.author, '') FROM public.books s WHERE s.id = p_edition.book_id AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL), p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                        p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId',
        -- a reading book linked to its printed copy: the shop book, only while it is approved
        (SELECT b.id FROM public.books b WHERE b.id = p_edition.book_id AND b.submission_status = 'approved'))
  END
$function$;

CREATE OR REPLACE FUNCTION public.reading_public_editions()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- Stage 195: one pass over the published editions. It used to call public._reading_meta about five times for every
  -- edition. The title, author, cover and bookId rules below are the rules of public._reading_meta: change them in both.
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version,
      -- Stage 203: a linked book (b is its approved shop book) shows the shop's title and author
      'title', CASE WHEN e.kind = 'book' OR nullif(btrim(b.title), '') IS NOT NULL THEN btrim(b.title) ELSE btrim(e.title) END,
      'author', btrim(coalesce(CASE WHEN e.kind = 'book' OR nullif(btrim(b.title), '') IS NOT NULL THEN b.author ELSE e.author END, '')),
      'cover', coalesce(
        CASE WHEN v.prep_params->>'useOwnCover' = 'true' AND v.cover_key IS NOT NULL
             THEN '/api/reading/asset/' || e.edition_key || '/' || v.version || '/cover/cover.webp' END,
        CASE WHEN e.kind = 'book' THEN nullif(btrim(coalesce(b.image_url, '')), '') ELSE e.cover_url END,
        CASE WHEN v.cover_key IS NOT NULL
             THEN '/api/reading/asset/' || e.edition_key || '/' || v.version || '/cover/cover.webp' END,
        (SELECT '/api/reading/asset/' || e.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
           FROM public.reading_pages pg WHERE pg.version_id = v.id AND pg.ord = 1)),
      'bookId', b.id, 'pageCount', v.page_count, 'publishedAt', e.published_at, 'firstPublishedAt', e.first_published_at,
      'locked', e.locked, 'lockedNote', e.locked_note,
      -- Stage 201: the book is set to show its PDF page instead of the shop's picture
      'ownCover', coalesce(v.prep_params->>'useOwnCover' = 'true', false) AND v.cover_key IS NOT NULL
    ) || CASE WHEN coalesce(rs.total_readers, 0) > 50 THEN jsonb_build_object('readerCount', rs.total_readers) ELSE '{}'::jsonb END AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    -- the shop book, only while it is approved; a shop-book edition also needs it to have a title
    LEFT JOIN public.books b ON b.id = e.book_id AND b.submission_status = 'approved'
    LEFT JOIN public.reading_view_stats rs ON rs.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'public' AND v.status = 'prepared' AND v.verified_at IS NOT NULL
      AND (e.kind IS DISTINCT FROM 'book' OR nullif(btrim(b.title), '') IS NOT NULL)
  ) s
$function$;

CREATE OR REPLACE FUNCTION public.search_reading_books(p_q text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH q AS (SELECT left(btrim(coalesce(p_q, '')), 200) AS s, private.kutadgu_search_key(left(coalesce(p_q, ''), 200)) AS k),
  pool AS MATERIALIZED (
    SELECT e.edition_key,
      CASE WHEN e.kind = 'book'
        THEN (SELECT concat_ws(' ', b.title, b.author) FROM public.books b WHERE b.id = e.book_id)
        ELSE coalesce((SELECT concat_ws(' ', b.title, b.author) FROM public.books b
                       WHERE b.id = e.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL),
                      concat_ws(' ', e.title, e.author))
      END AS words
    FROM public.reading_editions e, q
    WHERE q.k <> '' AND ((e.status = 'published' AND e.audience = 'public') OR (public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2'))
  ),
  direct AS MATERIALIZED (
    SELECT p.edition_key FROM pool p, q WHERE private.kutadgu_search_match(p.words, q.s)
  ),
  near AS MATERIALIZED (
    SELECT p.edition_key FROM pool p, q WHERE NOT EXISTS (SELECT 1 FROM direct) AND private.kutadgu_search_near(p.words, q.s)
  )
  SELECT jsonb_build_object(
    'near', EXISTS (SELECT 1 FROM near),
    'editions', coalesce((SELECT jsonb_agg(u.edition_key) FROM (SELECT edition_key FROM direct UNION ALL SELECT edition_key FROM near) u), '[]'::jsonb))
$function$;

CREATE OR REPLACE FUNCTION private.reading_edition_authors(p_edition reading_editions)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT DISTINCT private.reading_author_root(x.id) FROM (
    SELECT c.identity_id AS id FROM public.book_credits c WHERE c.book_id = p_edition.book_id AND c.role = 'author'
      AND (p_edition.kind = 'book' OR EXISTS (SELECT 1 FROM public.books s WHERE s.id = p_edition.book_id AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL))
    UNION ALL
    SELECT i.id FROM public.catalog_identities i WHERE p_edition.kind <> 'book' AND NOT EXISTS (SELECT 1 FROM public.books s WHERE s.id = p_edition.book_id AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL)
      AND i.name_key = public.catalog_identity_key(p_edition.author)
  ) x
$function$;

CREATE OR REPLACE FUNCTION private.reading_note_visible(p_viewer uuid, p_owner uuid, p_visibility text, p_status text, p_edition_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(CASE
    WHEN p_viewer IS NULL OR p_owner IS NULL OR p_status = 'removed' THEN false
    WHEN NOT private.reading_feature('notes', p_viewer) THEN false
    WHEN p_viewer = p_owner THEN true
    ELSE p_status = 'visible' AND p_visibility IN ('mutual', 'all')
      AND EXISTS (SELECT 1 FROM public.reading_editions e
                  WHERE e.id = p_edition_id AND e.status = 'published' AND e.audience = 'public' AND NOT e.is_kids)
      AND NOT private.reading_blocked(p_viewer, p_owner)
      AND (p_visibility = 'all' OR (
        EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_viewer AND f.followed_id = p_owner)
        AND EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_owner AND f.followed_id = p_viewer)))
    END, false)
$$;

CREATE OR REPLACE FUNCTION public.reading_notes_books(p_member_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_owner uuid; v_books jsonb;
BEGIN
  v_owner := CASE WHEN p_member_key IS NULL THEN v_uid ELSE private.reading_member_of(p_member_key) END;
  IF v_owner IS NULL OR private.reading_blocked(v_uid, v_owner) THEN RETURN jsonb_build_object('found', false, 'books', '[]'::jsonb); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('editionId', b.edition_key, 'title', coalesce(b.card->>'title', b.title),
      'cover', b.card->>'cover', 'open', b.card IS NOT NULL, 'updatedAt', b.at) ORDER BY b.at DESC), '[]'::jsonb) INTO v_books
  FROM (
    SELECT n.edition_key, max(n.updated_at) AS at, (array_agg(n.book_title ORDER BY n.updated_at DESC))[1] AS title,
           private.reading_book_card(n.edition_key) AS card
    FROM public.reading_notes n
    WHERE n.user_id = v_owner AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_id)
    GROUP BY n.edition_key
  ) b;
  RETURN jsonb_build_object('found', true, 'mine', v_owner = v_uid, 'person', private.reading_person(v_owner), 'books', v_books);
END
$$;

CREATE OR REPLACE FUNCTION private.reading_shelf_refresh()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_reads text[]; v_popular text[]; v_likes text[];
BEGIN
  -- readers of the last 30 days; the hashes are only counted, never read
  v_reads := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT s.edition_id, count(*) AS n FROM private.reading_view_sessions s
          WHERE s.day > (now() AT TIME ZONE 'utc')::date - 30 GROUP BY s.edition_id) v ON v.edition_id = e.id
    LEFT JOIN public.reading_view_stats t ON t.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, coalesce(t.total_readers, 0) DESC, e.edition_key);
  -- the ribbon needs real readers: at least ten reads in the thirty days, and never more than ten books
  v_popular := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT s.edition_id, count(*) AS n FROM private.reading_view_sessions s
          WHERE s.day > (now() AT TIME ZONE 'utc')::date - 30 GROUP BY s.edition_id HAVING count(*) >= 10) v ON v.edition_id = e.id
    LEFT JOIN public.reading_view_stats t ON t.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, coalesce(t.total_readers, 0) DESC, e.edition_key
    LIMIT 10);
  v_likes := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT l.edition_key, count(*) AS n FROM public.reading_likes l GROUP BY l.edition_key) v ON v.edition_key = e.edition_key
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, e.edition_key);
  INSERT INTO private.reading_shelf_cache (id, popular, read_order, like_order, computed_at)
  VALUES (true, v_popular, v_reads, v_likes, now())
  ON CONFLICT (id) DO UPDATE SET popular = excluded.popular, read_order = excluded.read_order, like_order = excluded.like_order,
    computed_at = excluded.computed_at;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_shelf_marks()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_day date := (now() AT TIME ZONE 'Europe/Istanbul')::date; v_today text; c private.reading_shelf_cache; v_recommended text[];
  v_open text[];
BEGIN
  SELECT * INTO c FROM private.reading_shelf_cache;
  IF NOT FOUND OR c.computed_at < now() - interval '2 hours' THEN
    PERFORM private.reading_shelf_refresh();
    SELECT * INTO c FROM private.reading_shelf_cache;
  END IF;
  -- newest recommendation first
  v_recommended := ARRAY(SELECT e.edition_key FROM public.reading_recommended r JOIN public.reading_editions e ON e.id = r.edition_id
    WHERE e.status = 'published' AND e.audience = 'public' ORDER BY r.created_at DESC, e.edition_key);
  -- a locked book cannot be opened, so it is never the book of the day
  v_open := ARRAY(SELECT e.edition_key FROM public.reading_recommended r JOIN public.reading_editions e ON e.id = r.edition_id
    WHERE e.status = 'published' AND e.audience = 'public' AND NOT e.locked ORDER BY r.created_at, e.edition_key);
  SELECT d.edition_key INTO v_today FROM private.reading_daily_pick d WHERE d.day = v_day;
  IF v_today IS NULL OR NOT (v_today = ANY (v_open)) THEN
    SELECT k.key INTO v_today FROM unnest(v_open) WITH ORDINALITY AS k(key, n)
     ORDER BY (SELECT max(d.day) FROM private.reading_daily_pick d WHERE d.edition_key = k.key AND d.day < v_day) NULLS FIRST, k.n
     LIMIT 1;
    IF v_today IS NOT NULL THEN
      INSERT INTO private.reading_daily_pick (day, edition_key) VALUES (v_day, v_today)
      ON CONFLICT (day) DO UPDATE SET edition_key = excluded.edition_key;
      DELETE FROM private.reading_daily_pick WHERE day < v_day - 400;
    END IF;
  END IF;
  RETURN jsonb_build_object('recommended', to_jsonb(v_recommended), 'today', v_today, 'popular', to_jsonb(c.popular),
    'reads', to_jsonb(c.read_order), 'likes', to_jsonb(c.like_order));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_kids_shelf()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH kids AS (
    SELECT e.edition_key, e.first_published_at, e.kids_recommended_at FROM public.reading_editions e
    WHERE e.is_kids AND e.status = 'published' AND e.audience = 'public'
  )
  SELECT jsonb_build_object(
    'books', coalesce((SELECT jsonb_agg(k.edition_key ORDER BY k.first_published_at DESC NULLS LAST, k.edition_key) FROM kids k), '[]'::jsonb),
    'recommended', coalesce((SELECT jsonb_agg(k.edition_key ORDER BY k.kids_recommended_at DESC, k.edition_key) FROM kids k
      WHERE k.kids_recommended_at IS NOT NULL), '[]'::jsonb))
$$;

SELECT private.reading_shelf_refresh();

-- what Stage 204 added is checked before it is removed (what is already gone is skipped)
DO $objects$
DECLARE r record; src text; def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.reading_one_copy_per_book()', 'fdf6bfe8b10f1b64cd8fcbd9e690b8b9'),
      ('public.reading_admin_reserved_books()', '9667556853f5994545276af7b1ecacd8')
  ) AS t(fn, md5)
  LOOP
    SELECT md5(p.prosrc) INTO src FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn);
    IF src IS NOT NULL AND src <> r.md5 THEN RAISE EXCEPTION 'STAGE204 rollback: % changed since; stop and compare first', r.fn; END IF;
  END LOOP;
  SELECT pg_get_triggerdef(g.oid) INTO def FROM pg_trigger g
   WHERE g.tgrelid = 'public.reading_editions'::regclass AND g.tgname = 'reading_editions_one_copy';
  IF def IS NOT NULL AND def <> 'CREATE TRIGGER reading_editions_one_copy BEFORE INSERT OR UPDATE OF book_id ON public.reading_editions FOR EACH ROW EXECUTE FUNCTION private.reading_one_copy_per_book()' THEN
    RAISE EXCEPTION 'STAGE204 rollback: trigger reading_editions_one_copy changed since; stop and compare first';
  END IF;
END
$objects$;

DROP TRIGGER IF EXISTS reading_editions_one_copy ON public.reading_editions;
DROP FUNCTION IF EXISTS private.reading_one_copy_per_book();
DROP FUNCTION IF EXISTS public.reading_admin_reserved_books();

NOTIFY pgrst, 'reload schema';

-- bk-455 goes back to its shop book, but only from exactly what Stage 204 left, and only while shop book 455 is still the
-- same hidden book. Anything else stops the whole rollback, and nothing changes.
DO $own$
DECLARE
  -- bk-455 and shop book 455 as they were read from the live database when this was written
  c_edition constant uuid := '899eaa3d-d9a0-445e-91cc-771959cdb7ca';
  c_version constant uuid := '93ea8ad5-664d-450f-9607-e2d6aaa7db1a';
  c_title constant text := 'ئانا يۇرت 3 قىسىم';
  c_author constant text := 'زوردۇن سابىر';
  c_cover constant text := 'https://www.kutadgubilik.com/__r2/book-covers/book-muqroccc/muqrvj3a-vx0lypib.webp';
  c_record constant jsonb := jsonb_build_object('stage', 204, 'bookId', 455, 'title', c_title, 'author', c_author, 'cover', c_cover);
  e public.reading_editions; b public.books%ROWTYPE; last_record jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = 'bk-455' FOR UPDATE;
  IF NOT FOUND OR e.id <> c_edition OR e.status <> 'published' OR e.audience <> 'public' OR e.published_version_id IS DISTINCT FROM c_version THEN
    RAISE EXCEPTION 'STAGE204 rollback: bk-455 is not the published reading book Stage 204 changed; stop and compare first';
  END IF;
  SELECT * INTO b FROM public.books WHERE id = 455 FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'STAGE204 rollback: shop book 455 is gone; stop and compare first';
  END IF;
  IF b.is_active IS DISTINCT FROM false OR b.submission_status IS DISTINCT FROM 'approved'
     OR b.title IS DISTINCT FROM c_title OR b.author IS DISTINCT FROM c_author OR b.image_url IS DISTINCT FROM c_cover THEN
    RAISE EXCEPTION 'STAGE204 rollback: shop book 455 changed since Stage 204; stop and compare first';
  END IF;
  -- already linked, as before Stage 204: nothing to do for this book
  IF e.kind = 'book' AND e.book_id = 455 AND e.title IS NULL AND e.author IS NULL AND e.cover_url IS NULL THEN RETURN; END IF;
  SELECT detail INTO last_record FROM public.reading_events
   WHERE edition_id = e.id AND action IN ('unlinked_from_shop', 'linked_to_shop_again') ORDER BY id DESC LIMIT 1;
  IF e.kind <> 'digital' OR e.book_id IS NOT NULL OR e.title IS DISTINCT FROM c_title OR e.author IS DISTINCT FROM c_author
     OR e.cover_url IS DISTINCT FROM c_cover OR last_record IS DISTINCT FROM c_record THEN
    RAISE EXCEPTION 'STAGE204 rollback: bk-455 changed since Stage 204; stop and compare first';
  END IF;
  UPDATE public.reading_editions
     SET kind = 'book', book_id = 455, title = NULL, author = NULL, cover_url = NULL, updated_at = now()
   WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'linked_to_shop_again', jsonb_build_object('stage', 204, 'bookId', 455));
END
$own$;

COMMIT;
