-- STAGE 204: a shop book that is hidden (is_active = false) or not approved gives a linked reading book nothing: no title,
-- author, picture, shop link, search words or author page. A linked reading book with its own title and author then shows
-- those. A shop-book edition has none of its own (the table forbids it), so it is not shown while its shop book is hidden.
-- The same rule as the shop's list (STAGE195). Four functions change, and one reading book (bk-455, below) gets its own
-- title, author and cover in the same transaction, so it stays readable. No table, grant or policy changes, and the shop's
-- books are only read. Needs STAGE203 first. Undo with STAGE204_READING_HIDDEN_SHOP_BOOKS_ROLLBACK.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if a function is not the one this file was written against, so a newer change is never overwritten.
DO $guard$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public._reading_meta(public.reading_editions)', '761a4ac196bea7a9a7884c9b1bbaee92', 'd01b739bb7c32072fc5fdf92aeaad19c'),
      ('public.reading_public_editions()', '1ea3a69ce22214d0c82c2a85b248497e', 'd538c2530bf2471e7e11820542d10119'),
      ('public.search_reading_books(text)', '476713e7caffbe5a8fca4dd416f2c121', '5028cb2c7d2c285f9de82964c4bc72af'),
      ('private.reading_edition_authors(public.reading_editions)', 'bfb3e29402071fd068738718e23681c5', '0c0fe84aae08fdd4daf3a3cfb33828ea')
  ) AS t(fn, expected, already)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.fn::regprocedure) NOT IN (r.expected, r.already) THEN
      RAISE EXCEPTION 'STAGE204: % is not as expected (is Stage 203 applied?); stop and compare first', r.fn;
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
      -- Stage 204: a hidden shop book gives nothing; a shop-book edition has no title of its own, so it is not shown
      WHERE b.id = p_edition.book_id AND b.is_active AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    -- Stage 203: a linked reading book shows the shop's title and author, as a shop-book edition does
    ELSE jsonb_build_object('title', coalesce((SELECT btrim(s.title) FROM public.books s WHERE s.id = p_edition.book_id AND s.is_active AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL), btrim(p_edition.title)),
      'author', btrim(coalesce((SELECT coalesce(s.author, '') FROM public.books s WHERE s.id = p_edition.book_id AND s.is_active AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL), p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                        p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId',
        -- a reading book linked to its printed copy: the shop book, only while it is shown in the shop
        (SELECT b.id FROM public.books b WHERE b.id = p_edition.book_id AND b.is_active AND b.submission_status = 'approved'))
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
    -- the shop book, only while it is shown in the shop (Stage 204); a shop-book edition also needs it to have a title
    LEFT JOIN public.books b ON b.id = e.book_id AND b.is_active AND b.submission_status = 'approved'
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
        THEN (SELECT concat_ws(' ', b.title, b.author) FROM public.books b
              WHERE b.id = e.book_id AND b.is_active AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL)
        ELSE coalesce((SELECT concat_ws(' ', b.title, b.author) FROM public.books b
                       WHERE b.id = e.book_id AND b.is_active AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL),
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
      AND EXISTS (SELECT 1 FROM public.books s WHERE s.id = p_edition.book_id AND s.is_active AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL)
    UNION ALL
    SELECT i.id FROM public.catalog_identities i WHERE p_edition.kind <> 'book' AND NOT EXISTS (SELECT 1 FROM public.books s WHERE s.id = p_edition.book_id AND s.is_active AND s.submission_status = 'approved' AND nullif(btrim(s.title), '') IS NOT NULL)
      AND i.name_key = public.catalog_identity_key(p_edition.author)
  ) x
$function$;

NOTIFY pgrst, 'reload schema';
-- One reading book. The owner keeps the single shop book 455 «ئانا يۇرت 3 قىسىم» hidden on purpose (the shop sells the
-- series set) and wants it to stay readable. Its reading copy bk-455 gets its own title, author and cover, copied as the
-- shop book has them now, and loses the link; it is then an unlinked reading book like any other. It stops if either book
-- is not what this was written for.
DO $own$
DECLARE e public.reading_editions; b public.books%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = 'bk-455' FOR UPDATE;
  IF NOT FOUND OR e.book_id IS NULL THEN RETURN; END IF;  -- no such reading book here, or it has its own details already
  IF e.book_id <> 455 OR e.kind <> 'book' THEN
    RAISE EXCEPTION 'STAGE204: bk-455 is not the shop-book edition of book 455; stop and compare first';
  END IF;
  SELECT * INTO b FROM public.books WHERE id = 455 FOR SHARE;
  IF b.is_active AND b.submission_status = 'approved' THEN
    RAISE EXCEPTION 'STAGE204: shop book 455 is shown in the shop again; decide about bk-455 first';
  END IF;
  IF nullif(btrim(b.title), '') IS NULL OR nullif(btrim(b.author), '') IS NULL OR coalesce(b.image_url, '') !~ '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'STAGE204: shop book 455 lacks a title, author or cover to copy; stop and compare first';
  END IF;
  UPDATE public.reading_editions
     SET kind = 'digital', book_id = NULL, title = b.title, author = b.author, cover_url = b.image_url, updated_at = now()
   WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'unlinked_from_shop',
    jsonb_build_object('stage', 204, 'bookId', 455, 'title', b.title, 'author', b.author, 'cover', b.image_url));
END
$own$;

COMMIT;
