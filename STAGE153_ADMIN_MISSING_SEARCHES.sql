-- Stage 153: read-only list of searched words the bookshop does not have.
-- Groups zero-result searches with the same spelling matching the public search uses,
-- and leaves out words that now find a book. Reads analytics_events and books only.
BEGIN;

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
            concat_ws(' ', b.title, b.author, b.category, b.isbn, b.translator, b.publisher), g.query)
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

REVOKE ALL ON FUNCTION public.get_kutadgu_missing_searches(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_kutadgu_missing_searches(integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_kutadgu_missing_searches(integer) TO authenticated;

COMMIT;
