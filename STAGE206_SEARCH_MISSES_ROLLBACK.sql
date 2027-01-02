-- Rollback for Stage 206. Roll the website and its Worker back first: the newer admin page asks for an area, which the
-- older function does not take. This removes the app's way to record searches and DELETES the searches recorded through it (words, area,
-- source and day only). The website's own searches are untouched.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if a function has been changed since Stage 206, so that a newer change is never removed.
DO $guard$
DECLARE r record; found text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.record_kutadgu_search_miss(text,text)', '1a60cad6725bdc79d47424a0d1e2c2ac'),
      ('public.record_kutadgu_search_miss(text,text,text)', '0710a9979bd739a89b622c54ab84cde0'),  -- an earlier form
      ('public.purge_kutadgu_search_misses()', '04789ae6df19cd28fadfa7525491da5b'),
      ('public.get_kutadgu_missing_searches(integer,text)', '2475efa85e42a6d18aa5973e92e88d4a'),
      ('private.kutadgu_search_keys_match(text,text)', '4682f09f0ee7d2e1fb80a46e6eaa450c')
  ) AS t(fn, md5)
  LOOP
    SELECT md5(p.prosrc) INTO found FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn);
    IF found IS NOT NULL AND found <> r.md5 THEN
      RAISE EXCEPTION 'STAGE206 rollback: % is not as Stage 206 left it; stop and compare first', r.fn;
    END IF;
  END LOOP;
END
$guard$;

DROP FUNCTION IF EXISTS public.record_kutadgu_search_miss(text, text);
DROP FUNCTION IF EXISTS public.record_kutadgu_search_miss(text, text, text);
DROP FUNCTION IF EXISTS public.purge_kutadgu_search_misses();
DROP FUNCTION IF EXISTS private.kutadgu_search_keys_match(text, text);
DROP FUNCTION IF EXISTS public.get_kutadgu_missing_searches(integer, text);

-- the list function exactly as Stage 162 left it
CREATE OR REPLACE FUNCTION public.get_kutadgu_missing_searches(p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := greatest(1, least(coalesce(p_days, 7), 90));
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

  SELECT EXISTS (
    SELECT 1 FROM public.analytics_events
    WHERE created_at >= v_since AND event_name = 'search'
  ) INTO v_has_search;

  SELECT count(*) INTO v_asks
  FROM public.analytics_events
  WHERE created_at >= v_since AND event_name = 'contact_click' AND category = 'ask_book';

  WITH q AS (
    SELECT
      left(regexp_replace(btrim(search_query), '[[:space:]]+', ' ', 'g'), 80) AS query,
      created_at
    FROM public.analytics_events
    WHERE created_at >= v_since
      AND search_query IS NOT NULL AND btrim(search_query) <> ''
      AND (
        (v_has_search AND event_name = 'search' AND result_count = 0)
        OR (NOT v_has_search AND event_name = 'zero_result_search' AND (result_count IS NULL OR result_count = 0))
      )
  ),
  keyed AS (
    SELECT query, created_at, private.kutadgu_search_key(query) AS k FROM q
  ),
  spelled AS (
    SELECT k, query, count(*) AS n, max(created_at) AS last_at
    FROM keyed WHERE k <> '' GROUP BY k, query
  ),
  grouped AS (
    SELECT
      k,
      (array_agg(query ORDER BY n DESC, last_at DESC))[1] AS query,
      sum(n)::integer AS searches,
      max(last_at) AS last_searched_at,
      count(*)::integer AS spellings
    FROM spelled GROUP BY k
  ),
  checked AS (
    SELECT g.*,
      EXISTS (
        SELECT 1 FROM public.books b
        WHERE b.is_active IS TRUE
          AND private.kutadgu_search_match(
            concat_ws(' ', b.title, b.author, b.category, b.isbn,
              array_to_string(private.kutadgu_isbn_forms(b.isbn), ' '), b.translator, b.publisher), g.query)
      ) AS found_now
    FROM grouped g
  )
  SELECT
    coalesce(sum(searches) FILTER (WHERE NOT found_now), 0),
    count(*) FILTER (WHERE NOT found_now),
    count(*) FILTER (WHERE found_now),
    coalesce((
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.searches DESC, p.last_searched_at DESC)
      FROM (
        SELECT query, searches, spellings, last_searched_at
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

REVOKE ALL ON FUNCTION public.get_kutadgu_missing_searches(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_kutadgu_missing_searches(integer) TO authenticated;

DROP TABLE IF EXISTS private.kutadgu_search_misses, private.kutadgu_search_miss_limits;

NOTIFY pgrst, 'reload schema';
COMMIT;
