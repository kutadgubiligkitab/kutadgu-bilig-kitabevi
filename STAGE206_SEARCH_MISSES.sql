-- Stage 206: the admin list of searches with no results knows the area (shop or free reading) and the source (website
-- or app), and the app gets one safe way to record such a search.
--
-- Apply once in the Supabase SQL Editor, BEFORE the website that uses it is deployed (the older admin page keeps working
-- and shows the shop list). Rollback: STAGE206_SEARCH_MISSES_ROLLBACK.sql.
--
-- The website's own searches stay where they are (analytics_events): the website has no free-reading search box, so they
-- are all shop searches from the website. The app's searches go into a new table that holds the words, the area, the
-- source and the day, and nothing about the reader: no account, e-mail, user id, device id or network address.
-- The limit against spam keeps only a scrambled form of the caller's address, in a separate table, without the words,
-- under a daily key that is thrown away.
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

-- how many records each caller made in each minute; '*' counts everyone together
CREATE TABLE IF NOT EXISTS private.kutadgu_search_miss_limits (
  caller text NOT NULL,
  minute timestamptz NOT NULL,
  n integer NOT NULL,
  PRIMARY KEY (caller, minute)
);
CREATE TABLE IF NOT EXISTS private.kutadgu_search_miss_salt (day date PRIMARY KEY, salt text NOT NULL);

ALTER TABLE private.kutadgu_search_misses ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kutadgu_search_miss_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kutadgu_search_miss_salt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.kutadgu_search_misses, private.kutadgu_search_miss_limits, private.kutadgu_search_miss_salt
  FROM PUBLIC, anon, authenticated, service_role;

-- The one way to record a search with no results. Anyone may call it; it can only add, never read.
-- Returns true when the search was kept. false: nothing searchable, private-looking text, over a limit, or busy.
CREATE OR REPLACE FUNCTION public.record_kutadgu_search_miss(p_query text, p_area text, p_source text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_query text;
  v_ascii text;
  v_day date := (timezone('Europe/Istanbul', now()))::date;
  v_minute timestamptz := date_trunc('minute', now());
  v_headers json;
  v_salt text;
  v_caller text;
BEGIN
  IF p_area IS NULL OR p_area NOT IN ('shop', 'reading') THEN
    RAISE EXCEPTION 'Unknown area' USING ERRCODE = '22023';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('web', 'app') THEN
    RAISE EXCEPTION 'Unknown source' USING ERRCODE = '22023';
  END IF;
  IF p_query IS NULL OR char_length(p_query) > 200 THEN
    RAISE EXCEPTION 'Invalid search text' USING ERRCODE = '22023';
  END IF;

  -- control characters become spaces; zero-width space and text-direction marks are dropped
  v_query := translate(regexp_replace(p_query, '[[:cntrl:]]', ' ', 'g'),
    chr(8203) || chr(8206) || chr(8207) || chr(8234) || chr(8235) || chr(8236) || chr(8237) || chr(8238)
      || chr(8294) || chr(8295) || chr(8296) || chr(8297) || chr(65279), '');
  v_query := btrim(left(btrim(regexp_replace(v_query, '[[:space:]]+', ' ', 'g')), 80));
  IF v_query = '' OR private.kutadgu_search_key(v_query) = '' THEN RETURN false; END IF;

  -- never keep what looks like an e-mail address, a password or a telephone number (the website's rule, a little stricter)
  v_ascii := translate(v_query, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  IF v_query ~ '@' OR v_query ~* '(password|passwd|parol|secret|token|email)'
     OR v_query ~ '(پارول|ئېلېكترونلۇق خەت|ئېلېكتىرونلۇق خەت|تېلېفون|ئادرېس)'
     OR (char_length(regexp_replace(v_ascii, '[^0-9]', '', 'g')) >= 9
         AND regexp_replace(v_ascii, '[[:space:]-]', '', 'g') !~ '^97[89][0-9]{10}$') THEN
    RETURN false;
  END IF;

  -- one at a time, so that the limits are exact. A call that arrives meanwhile is skipped, never queued, so a flood
  -- cannot tie up database connections waiting their turn
  IF NOT pg_try_advisory_xact_lock(hashtext('kutadgu_search_miss')) THEN RETURN false; END IF;
  DELETE FROM private.kutadgu_search_miss_salt WHERE day < v_day;
  INSERT INTO private.kutadgu_search_miss_salt (day, salt) VALUES (v_day, gen_random_uuid()::text) ON CONFLICT (day) DO NOTHING;
  SELECT s.salt INTO v_salt FROM private.kutadgu_search_miss_salt s WHERE s.day = v_day;
  DELETE FROM private.kutadgu_search_miss_limits WHERE minute < now() - interval '24 hours';

  -- cf-connecting-ip is set by Supabase's own front door on every request
  v_headers := nullif(current_setting('request.headers', true), '')::json;
  v_caller := md5(v_salt || coalesce(nullif(v_headers->>'cf-connecting-ip', ''),
                                     nullif(split_part(v_headers->>'x-forwarded-for', ',', 1), ''), 'unknown'));
  -- per caller 10 a minute and 200 a day; everyone together 60 a minute and 3000 a day
  IF EXISTS (
    SELECT 1 FROM private.kutadgu_search_miss_limits l WHERE l.caller IN (v_caller, '*')
    GROUP BY l.caller
    HAVING coalesce(sum(l.n) FILTER (WHERE l.minute = v_minute), 0) >= CASE WHEN l.caller = '*' THEN 60 ELSE 10 END
        OR sum(l.n) >= CASE WHEN l.caller = '*' THEN 3000 ELSE 200 END
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO private.kutadgu_search_miss_limits AS l (caller, minute, n) VALUES (v_caller, v_minute, 1), ('*', v_minute, 1)
  ON CONFLICT (caller, minute) DO UPDATE SET n = l.n + 1;

  -- the list never looks further back than 90 days
  DELETE FROM private.kutadgu_search_misses WHERE day < v_day - 90;
  INSERT INTO private.kutadgu_search_misses (area, source, query, day) VALUES (p_area, p_source, v_query, v_day);
  RETURN true;
END
$function$;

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
  keyed AS (
    SELECT query, created_at, source, private.kutadgu_search_key(query) AS k FROM q
  ),
  spelled AS (
    SELECT k, query, count(*) AS n, max(created_at) AS last_at,
      bool_or(source = 'web') AS web, bool_or(source = 'app') AS app
    FROM keyed WHERE k <> '' GROUP BY k, query
  ),
  grouped AS (
    SELECT
      k,
      (array_agg(query ORDER BY n DESC, last_at DESC))[1] AS query,
      sum(n)::integer AS searches,
      max(last_at) AS last_searched_at,
      count(*)::integer AS spellings,
      array_remove(ARRAY[CASE WHEN bool_or(web) THEN 'web' END, CASE WHEN bool_or(app) THEN 'app' END], NULL) AS sources
    FROM spelled GROUP BY k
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
  checked AS (
    SELECT g.*,
      CASE WHEN v_area = 'reading' THEN
        EXISTS (SELECT 1 FROM reading r WHERE private.kutadgu_search_match(r.words, g.query))
      ELSE
        EXISTS (
          SELECT 1 FROM public.books b
          WHERE b.is_active IS TRUE
            AND private.kutadgu_search_match(
              concat_ws(' ', b.title, b.author, b.category, b.isbn,
                array_to_string(private.kutadgu_isbn_forms(b.isbn), ' '), b.translator, b.publisher), g.query)
        )
      END AS found_now
    FROM grouped g
  )
  SELECT
    coalesce(sum(searches) FILTER (WHERE NOT found_now), 0),
    count(*) FILTER (WHERE NOT found_now),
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

REVOKE ALL ON FUNCTION public.record_kutadgu_search_miss(text, text, text), public.get_kutadgu_missing_searches(integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_kutadgu_search_miss(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_kutadgu_missing_searches(integer, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
