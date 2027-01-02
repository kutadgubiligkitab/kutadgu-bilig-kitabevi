-- Stage 206: the admin list of searches with no results knows the area (shop or free reading) and the source (website
-- or app), and the app gets one safe way to record such a search.
--
-- Apply once in the Supabase SQL Editor, BEFORE the website and Worker that use it are deployed (the older admin page
-- keeps working and shows the shop list). Rollback: STAGE206_SEARCH_MISSES_ROLLBACK.sql.
--
-- The website's own searches stay where they are (analytics_events): the website has no free-reading search box, so they
-- are all shop searches from the website. The app's searches go into a new table that holds the words, the area, the
-- source and the day, and nothing about the reader: no account, e-mail, user id, device id or network address.
--
-- Who may record: only the website's Worker, with the service key (POST /api/search-miss). The app never calls the
-- database itself. Before it calls, the Worker checks the input and applies its limits, among them a Durable Object that
-- counts for the whole world (60 a minute, 3000 in 24 hours, 100 in 24 hours for one caller). No caller and no address
-- reaches the database. The database keeps its own limit on everyone together as a last safety net:
--   per minute    60 records in one clock minute (UTC, second 0 to 59); the count starts again at the next minute
--   per 24 hours  3000 records in the 24 hours before the call, counted in whole minutes (it slides: not a calendar day)
-- A refused or skipped call adds nothing to either count.
-- Nothing is cleared while a search is recorded: the Worker's hourly job calls purge_kutadgu_search_misses(), which
-- removes searches older than 90 days and counts older than 24 hours.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if the list function is not the one this file was written against, so a newer change is never overwritten.
DO $guard$
BEGIN
  IF to_regprocedure('public.get_kutadgu_missing_searches(integer)') IS NOT NULL
     AND (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.get_kutadgu_missing_searches(integer)'))
         <> 'b6ed381f46a049a2265e7a5643fa4836' THEN
    RAISE EXCEPTION 'STAGE206: get_kutadgu_missing_searches is not as expected; stop and compare first';
  END IF;
  IF to_regprocedure('public.get_kutadgu_missing_searches(integer)') IS NULL
     AND to_regprocedure('public.get_kutadgu_missing_searches(integer,text)') IS NULL THEN
    RAISE EXCEPTION 'STAGE206: apply Stage 153 and Stage 162 first';
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS private.kutadgu_search_misses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- random, so it says nothing about the order of arrival
  area text NOT NULL CHECK (area IN ('shop', 'reading')),
  source text NOT NULL CHECK (source IN ('web', 'app')),
  query text NOT NULL CHECK (char_length(query) BETWEEN 1 AND 80),
  day date NOT NULL                                -- the Istanbul day only, never a clock time
);
CREATE INDEX IF NOT EXISTS kutadgu_search_misses_day_idx ON private.kutadgu_search_misses (day);

-- how many searches were recorded in each minute, everyone together
CREATE TABLE IF NOT EXISTS private.kutadgu_search_miss_limits (
  minute timestamptz PRIMARY KEY,
  n integer NOT NULL
);

ALTER TABLE private.kutadgu_search_misses ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kutadgu_search_miss_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.kutadgu_search_misses, private.kutadgu_search_miss_limits FROM PUBLIC, anon, authenticated, service_role;

-- An earlier form of this file took the source from the caller and was open to readers: it must not survive.
DROP FUNCTION IF EXISTS public.record_kutadgu_search_miss(text, text, text);

-- The one way to record a search with no results, for the Worker only. The source is always 'app'.
-- Returns true when the search was kept. false: nothing searchable, private-looking text, over a limit, or busy.
CREATE OR REPLACE FUNCTION public.record_kutadgu_search_miss(p_query text, p_area text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_query text;
  v_ascii text;
  v_minute timestamptz := date_trunc('minute', now());
BEGIN
  IF p_area IS NULL OR p_area NOT IN ('shop', 'reading') THEN
    RAISE EXCEPTION 'Unknown area' USING ERRCODE = '22023';
  END IF;
  IF p_query IS NULL OR char_length(p_query) > 200 THEN
    RAISE EXCEPTION 'Invalid search text' USING ERRCODE = '22023';
  END IF;

  -- full-width and other look-alike forms become the ordinary ones (NFKC), control characters become spaces, and
  -- invisible characters (zero width, soft hyphen, text direction) are dropped. The Worker does the same.
  v_query := translate(regexp_replace(normalize(p_query, NFKC), '[[:cntrl:]]', ' ', 'g'),
    chr(173) || chr(8203) || chr(8204) || chr(8205) || chr(8206) || chr(8207) || chr(8234) || chr(8235) || chr(8236)
      || chr(8237) || chr(8238) || chr(8288) || chr(8289) || chr(8290) || chr(8291) || chr(8292) || chr(8294)
      || chr(8295) || chr(8296) || chr(8297) || chr(65279), '');
  v_query := btrim(regexp_replace(v_query, '[[:space:]]+', ' ', 'g'));

  -- never keep what looks like an e-mail address, a password or a telephone number (the website's rule, a little
  -- stricter). The whole text is checked, before it is cut, so nothing hides behind the cut
  v_ascii := translate(v_query, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  IF v_query ~ '@' OR v_query ~* '(password|passwd|parol|secret|token|email)'
     OR v_query ~ '(پارول|ئېلېكترونلۇق خەت|ئېلېكتىرونلۇق خەت|تېلېفون|ئادرېس)'
     OR (char_length(regexp_replace(v_ascii, '[^0-9]', '', 'g')) >= 9
         AND regexp_replace(v_ascii, '[[:space:]-]', '', 'g') !~ '^97[89][0-9]{10}$') THEN
    RETURN false;
  END IF;

  v_query := btrim(left(v_query, 80));
  IF v_query = '' OR private.kutadgu_search_key(v_query) = '' THEN RETURN false; END IF;

  -- one at a time, so that the limits are exact. A call that arrives meanwhile is skipped, never queued, so a flood
  -- cannot tie up database connections waiting their turn
  IF NOT pg_try_advisory_xact_lock(hashtext('kutadgu_search_miss')) THEN RETURN false; END IF;
  IF coalesce((SELECT l.n FROM private.kutadgu_search_miss_limits l WHERE l.minute = v_minute), 0) >= 60
     OR coalesce((SELECT sum(l.n) FROM private.kutadgu_search_miss_limits l
                  WHERE l.minute > now() - interval '24 hours'), 0) >= 3000 THEN
    RETURN false;
  END IF;
  INSERT INTO private.kutadgu_search_miss_limits AS l (minute, n) VALUES (v_minute, 1)
  ON CONFLICT (minute) DO UPDATE SET n = l.n + 1;
  INSERT INTO private.kutadgu_search_misses (area, source, query, day)
  VALUES (p_area, 'app', v_query, (timezone('Europe/Istanbul', now()))::date);
  RETURN true;
END
$function$;

-- The Worker's hourly job: what the list can no longer show, and the counts that no longer matter.
CREATE OR REPLACE FUNCTION public.purge_kutadgu_search_misses()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_removed integer;
BEGIN
  DELETE FROM private.kutadgu_search_miss_limits WHERE minute <= now() - interval '24 hours';
  -- the list never looks further back than 90 days
  DELETE FROM private.kutadgu_search_misses WHERE day < (timezone('Europe/Istanbul', now()))::date - 90;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed;
END
$function$;

-- The comparison of private.kutadgu_search_match, for texts that are already in their comparison form, so that a
-- report can prepare each book once instead of once for every word. Keep it in step with that function.
CREATE OR REPLACE FUNCTION private.kutadgu_search_keys_match(p_t text, p_q text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $function$
DECLARE
  w text;
  compact text := replace(p_q, ' ', '');
BEGIN
  IF p_q = '' THEN RETURN false; END IF;
  IF char_length(compact) >= 4 AND strpos(replace(p_t, ' ', ''), compact) > 0 THEN RETURN true; END IF;
  FOREACH w IN ARRAY string_to_array(p_q, ' ') LOOP
    IF strpos(CASE WHEN char_length(w) < 3 THEN ' ' || p_t ELSE p_t END, CASE WHEN char_length(w) < 3 THEN ' ' || w ELSE w END) = 0 THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION private.kutadgu_search_keys_match(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Admin: searched words with no result, for one area. The older page asks without an area and gets the shop.
DROP FUNCTION IF EXISTS public.get_kutadgu_missing_searches(integer);
CREATE OR REPLACE FUNCTION public.get_kutadgu_missing_searches(p_days integer DEFAULT 7, p_area text DEFAULT 'shop')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_days integer := greatest(1, least(coalesce(p_days, 7), 90));
  v_area text := coalesce(p_area, 'shop');
  v_today date := (timezone('Europe/Istanbul', now()))::date;
  v_since timestamptz := (v_today - (v_days - 1))::timestamp AT TIME ZONE 'Europe/Istanbul';
  v_has_search boolean;
  v_items jsonb := '[]'::jsonb;
  v_total_searches bigint := 0;
  v_total_groups bigint := 0;
  v_found_groups bigint := 0;
  v_asks bigint := 0;
BEGIN
  IF NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'admin only';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF v_area NOT IN ('shop', 'reading') THEN
    RAISE EXCEPTION 'Unknown area' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.analytics_events
    WHERE created_at >= v_since AND event_name = 'search'
  ) INTO v_has_search;

  IF v_area = 'shop' THEN
    SELECT count(*) INTO v_asks
    FROM public.analytics_events
    WHERE created_at >= v_since AND event_name = 'contact_click' AND category = 'ask_book';
  END IF;

  WITH q AS (
    -- the website's own searches: all of them are shop searches
    SELECT
      left(regexp_replace(btrim(search_query), '[[:space:]]+', ' ', 'g'), 80) AS query,
      created_at, 'web'::text AS source
    FROM public.analytics_events
    WHERE v_area = 'shop' AND created_at >= v_since
      AND search_query IS NOT NULL AND btrim(search_query) <> ''
      AND (
        (v_has_search AND event_name = 'search' AND result_count = 0)
        OR (NOT v_has_search AND event_name = 'zero_result_search' AND (result_count IS NULL OR result_count = 0))
      )
    UNION ALL
    SELECT m.query, m.day::timestamp AT TIME ZONE 'Europe/Istanbul', m.source
    FROM private.kutadgu_search_misses m
    WHERE m.area = v_area AND m.day >= v_today - (v_days - 1)
  ),
  spelled AS (
    SELECT query, count(*) AS n, max(created_at) AS last_at,
      bool_or(source = 'web') AS web, bool_or(source = 'app') AS app
    FROM q GROUP BY query
  ),
  grouped AS (
    SELECT
      k,
      (array_agg(query ORDER BY n DESC, last_at DESC))[1] AS query,
      sum(n)::integer AS searches,
      max(last_at) AS last_searched_at,
      count(*)::integer AS spellings,
      array_remove(ARRAY[CASE WHEN bool_or(web) THEN 'web' END, CASE WHEN bool_or(app) THEN 'app' END], NULL) AS sources
    FROM (SELECT s.*, private.kutadgu_search_key(s.query) AS k FROM spelled s OFFSET 0) keyed
    WHERE k <> '' GROUP BY k
  ),
  -- comparing a word with the whole catalog is the costly part, so only the 200 most searched words are compared:
  -- enough to fill the list of 100, however many different words were searched
  leading_words AS MATERIALIZED (
    SELECT * FROM grouped ORDER BY searches DESC, last_searched_at DESC, k LIMIT 200
  ),
  -- the reading books readers can search, with the same words as search_reading_books uses
  reading AS MATERIALIZED (
    SELECT CASE WHEN e.kind = 'book'
        THEN (SELECT concat_ws(' ', b.title, b.author) FROM public.books b
              WHERE b.id = e.book_id AND b.is_active AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL)
        ELSE coalesce((SELECT concat_ws(' ', b.title, b.author) FROM public.books b
                       WHERE b.id = e.book_id AND b.is_active AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL),
                      concat_ws(' ', e.title, e.author))
      END AS words
    FROM public.reading_editions e
    WHERE v_area = 'reading' AND e.status = 'published' AND e.audience = 'public'
  ),
  catalog AS (
    SELECT r.words FROM reading r
    UNION ALL
    SELECT concat_ws(' ', b.title, b.author, b.category, b.isbn,
      array_to_string(private.kutadgu_isbn_forms(b.isbn), ' '), b.translator, b.publisher)
    FROM public.books b WHERE v_area = 'shop' AND b.is_active IS TRUE
  ),
  -- each book and each word is put into its comparison form once; the second form is the one search uses for ې
  hay AS MATERIALIZED (
    SELECT private.kutadgu_search_key(c.words) AS t, private.kutadgu_search_key(translate(c.words, U&'\06D0', U&'\06D5')) AS t2
    FROM catalog c
  ),
  wanted AS MATERIALIZED (
    SELECT g.*, private.kutadgu_search_key(g.query) AS q1, private.kutadgu_search_key(translate(g.query, U&'\06D0', U&'\06D5')) AS q2
    FROM leading_words g
  ),
  checked AS (
    SELECT g.*,
      EXISTS (SELECT 1 FROM hay h
        WHERE private.kutadgu_search_keys_match(h.t, g.q1) OR private.kutadgu_search_keys_match(h.t2, g.q2)) AS found_now
    FROM wanted g
  )
  -- the totals cover every word; a word beyond the compared ones counts as still missing
  SELECT
    (SELECT coalesce(sum(a.searches), 0) FROM grouped a) - coalesce(sum(searches) FILTER (WHERE found_now), 0),
    (SELECT count(*) FROM grouped) - count(*) FILTER (WHERE found_now),
    count(*) FILTER (WHERE found_now),
    coalesce((
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.searches DESC, p.last_searched_at DESC)
      FROM (
        SELECT query, searches, spellings, last_searched_at, sources
        FROM checked WHERE NOT found_now
        ORDER BY searches DESC, last_searched_at DESC
        LIMIT 100
      ) p
    ), '[]'::jsonb)
  INTO v_total_searches, v_total_groups, v_found_groups, v_items
  FROM checked;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'timezone', 'Europe/Istanbul',
    'area', v_area,
    'days', v_days,
    'since', v_since,
    'total_searches', v_total_searches,
    'total_words', v_total_groups,
    'words_found_now', v_found_groups,
    'ask_taps', v_asks,
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_kutadgu_search_miss(text, text), public.purge_kutadgu_search_misses(),
  public.get_kutadgu_missing_searches(integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_kutadgu_search_miss(text, text), public.purge_kutadgu_search_misses() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_kutadgu_missing_searches(integer, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
