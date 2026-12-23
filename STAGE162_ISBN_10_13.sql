-- Stage 162: a 10 digit ISBN and its 13 digit form find the same book.
-- Matching only: no stored ISBN is changed and no row is written.
-- Website and mobile app search (query_public_book_catalog, same signature),
-- the add-to-set lookup by ISBN and the missing searches report.
BEGIN;

-- The number as written (digits and X only), then its other form when the check
-- digit is right. Only 978 numbers have a 10 digit form.
CREATE OR REPLACE FUNCTION private.kutadgu_isbn_forms(p_value text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $isbn_forms$
  WITH d AS (
    SELECT upper(regexp_replace(coalesce(p_value, ''), '[^0-9Xx]', '', 'g')) AS n
  ),
  alt AS (
    SELECT d.n,
      CASE
        WHEN d.n ~ '^[0-9]{9}[0-9X]$' THEN
          CASE WHEN (
            SELECT sum((CASE WHEN substr(d.n, i, 1) = 'X' THEN '10' ELSE substr(d.n, i, 1) END)::integer * (11 - i))
            FROM generate_series(1, 10) AS i
          ) % 11 = 0 THEN
            '978' || substr(d.n, 1, 9) || ((10 - (
              SELECT sum(substr('978' || substr(d.n, 1, 9), i, 1)::integer * CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END)
              FROM generate_series(1, 12) AS i
            ) % 10) % 10)::text
          END
        WHEN d.n ~ '^978[0-9]{10}$' THEN
          CASE WHEN (
            SELECT sum(substr(d.n, i, 1)::integer * CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END)
            FROM generate_series(1, 13) AS i
          ) % 10 = 0 THEN
            substr(d.n, 4, 9) || substr('0123456789X', (((11 - (
              SELECT sum(substr(d.n, 3 + i, 1)::integer * (11 - i)) FROM generate_series(1, 9) AS i
            ) % 11) % 11) + 1)::integer, 1)
          END
      END AS other
    FROM d
  )
  SELECT CASE
    WHEN n = '' THEN '{}'::text[]
    WHEN other IS NULL THEN ARRAY[n]
    ELSE ARRAY[n, other]
  END
  FROM alt
$isbn_forms$;

REVOKE ALL ON FUNCTION private.kutadgu_isbn_forms(text) FROM PUBLIC, anon, authenticated;

-- Public catalog search (website and app).
CREATE OR REPLACE FUNCTION public.query_public_book_catalog(p_query jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_search text;
  v_category text;
  v_source text;
  v_sort text;
  v_credit_id text;
  v_credit_role text;
  v_min_price numeric;
  v_max_price numeric;
  v_offset integer;
  v_limit integer;
  v_sources jsonb;
  v_ids jsonb;
  v_total bigint;
  v_items jsonb;
  v_rank_text text;
  v_isbn_digits text;
  v_isbn_forms text[];
BEGIN
  IF p_query IS NULL OR jsonb_typeof(p_query) <> 'object' THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END IF;
  v_search := nullif(btrim(coalesce(p_query->>'search', '')), '');
  v_rank_text := nullif(regexp_replace(replace(coalesce(v_search, ''), '%', ' '), '[[:space:]]+', ' ', 'g'), '');
  v_isbn_digits := CASE
    WHEN v_search ~ '^[0-9Xx%[:space:]-]+$'
      THEN nullif(upper(regexp_replace(v_search, '[^0-9Xx]', '', 'g')), '')
    ELSE NULL
  END;
  IF v_isbn_digits IS NOT NULL AND char_length(v_isbn_digits) NOT IN (10, 13) THEN
    v_isbn_digits := NULL;
  END IF;
  -- the 10 and the 13 digit form of the same number
  v_isbn_forms := private.kutadgu_isbn_forms(v_isbn_digits);
  v_category := nullif(btrim(coalesce(p_query->>'category', '')), '');
  v_source := nullif(btrim(coalesce(p_query->>'source', '')), '');
  v_sort := lower(btrim(coalesce(p_query->>'sort', 'new')));
  v_credit_id := nullif(btrim(coalesce(p_query->>'credit_id', '')), '');
  v_credit_role := nullif(btrim(coalesce(p_query->>'credit_role', '')), '');
  v_sources := nullif(p_query->'sources', 'null'::jsonb);
  v_ids := nullif(p_query->'ids', 'null'::jsonb);
  BEGIN
    v_min_price := nullif(p_query->>'min_price', '')::numeric;
    v_max_price := nullif(p_query->>'max_price', '')::numeric;
    v_offset := coalesce((p_query->>'offset')::integer, 0);
    v_limit := coalesce((p_query->>'limit')::integer, 24);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END;
  IF v_offset < 0 OR v_offset > 1000000 OR v_limit < 1 OR v_limit > 100
     OR v_min_price < 0 OR v_max_price < 0
     OR v_min_price IS NOT NULL AND v_max_price IS NOT NULL AND v_min_price > v_max_price THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END IF;
  IF v_sources IS NOT NULL AND jsonb_typeof(v_sources) <> 'array'
     OR v_ids IS NOT NULL AND jsonb_typeof(v_ids) <> 'array' THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END IF;
  IF char_length(coalesce(v_search, '')) > 300
     OR v_sources IS NOT NULL AND jsonb_array_length(v_sources) > 50
     OR v_ids IS NOT NULL AND jsonb_array_length(v_ids) > 100 THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END IF;
  IF v_sort NOT IN (
    'new', 'title', 'author', 'pricelow', 'price_low', 'pricehigh', 'price_high',
    'bestseller', 'recommended', 'relevance', 'discover'
  ) THEN
    RAISE EXCEPTION 'invalid_catalog_sort' USING ERRCODE = '22023';
  END IF;
  IF v_credit_role IS NOT NULL AND v_credit_role NOT IN ('author', 'translator', 'publisher') THEN
    RAISE EXCEPTION 'invalid_catalog_credit_role' USING ERRCODE = '22023';
  END IF;

  WITH units AS MATERIALIZED (
    SELECT * FROM private.kutadgu_public_catalog_units()
  ),
  hay AS MATERIALIZED (
    SELECT
      u.*,
      CASE WHEN v_search IS NULL THEN NULL ELSE concat_ws(
        ' ',
        u.title,
        u.author,
        u.category,
        u.source,
        CASE
          WHEN u.kind = 'book' THEN (
            SELECT b.isbn
            FROM public.books AS b
            WHERE b.id = u.book_id
          )
          ELSE (
            SELECT string_agg(
              concat_ws(' ', b.title, b.author, b.category, b.isbn),
              ' ' ORDER BY m.position
            )
            FROM public.book_volume_group_members AS m
            JOIN public.books AS b ON b.id = m.book_id
            WHERE m.group_id = u.group_id
          )
        END
      ) END AS hay_text,
      CASE WHEN v_search IS NULL THEN NULL ELSE
        CASE
          WHEN u.kind = 'book' THEN (
            SELECT concat_ws(' ', b.translator, b.publisher)
            FROM public.books AS b
            WHERE b.id = u.book_id
          )
          ELSE (
            SELECT string_agg(concat_ws(' ', b.translator, b.publisher), ' ' ORDER BY m.position)
            FROM public.book_volume_group_members AS m
            JOIN public.books AS b ON b.id = m.book_id
            WHERE m.group_id = u.group_id
          )
        END
      END AS credit_text
    FROM units AS u
  ),
  scored AS MATERIALIZED (
    SELECT
      h.*,
      (v_search IS NOT NULL AND h.hay_text ILIKE '%' || v_search || '%') AS exact_hit,
      (v_search IS NOT NULL AND (
        h.hay_text ILIKE '%' || v_search || '%'
        OR private.kutadgu_search_match(concat_ws(' ', h.hay_text, h.credit_text), v_search)
      )) AS variant_hit,
      (v_isbn_digits IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM unnest(v_isbn_forms) AS f(form)
          WHERE regexp_replace(coalesce(h.hay_text, ''), '[^0-9Xx]', '', 'g') ILIKE '%' || f.form || '%'
        )) AS isbn_hit
    FROM hay AS h
  ),
  filtered AS MATERIALIZED (
    SELECT u.*
    FROM scored AS u
    WHERE (v_search IS NULL OR u.exact_hit OR u.variant_hit OR u.isbn_hit)
      AND (v_category IS NULL OR u.category = v_category)
      AND (v_source IS NULL OR u.source = v_source)
      AND (
        v_sources IS NULL
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(v_sources) AS wanted(source)
          WHERE wanted.source = u.source
        )
      )
      AND (v_min_price IS NULL OR u.price >= v_min_price)
      AND (v_max_price IS NULL OR u.price <= v_max_price)
      AND (coalesce((p_query->>'recommended')::boolean, false) IS NOT TRUE OR u.is_recommended)
      AND (coalesce((p_query->>'bestseller')::boolean, false) IS NOT TRUE OR u.is_bestseller)
      AND (coalesce((p_query->>'new_only')::boolean, false) IS NOT TRUE OR u.is_new)
      AND (
        v_ids IS NULL
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(v_ids) AS wanted(id)
          WHERE wanted.id = u.unit_id
             OR wanted.id = coalesce(u.book_id, u.representative_book_id)::text
        )
      )
      AND (
        v_credit_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.book_credits AS bc
          WHERE bc.identity_id::text = v_credit_id
            AND (v_credit_role IS NULL OR bc.role = v_credit_role)
            AND (
              bc.book_id = u.book_id
              OR u.group_id IS NOT NULL AND EXISTS (
                SELECT 1
                FROM public.book_volume_group_members AS gm
                WHERE gm.group_id = u.group_id AND gm.book_id = bc.book_id
              )
            )
        )
      )
  ),
  ordered AS (
    SELECT
      f.*,
      row_number() OVER (
        ORDER BY
          CASE WHEN v_ids IS NOT NULL THEN (
            SELECT min(wanted.ordinality)
            FROM jsonb_array_elements_text(v_ids) WITH ORDINALITY AS wanted(id, ordinality)
            WHERE wanted.id = f.unit_id
               OR wanted.id = coalesce(f.book_id, f.representative_book_id)::text
          ) END ASC NULLS LAST,
          CASE WHEN v_sort IN ('pricelow', 'price_low') THEN f.price END ASC NULLS LAST,
          CASE WHEN v_sort IN ('pricehigh', 'price_high') THEN f.price END DESC NULLS LAST,
          CASE WHEN v_sort = 'title' THEN lower(f.title) END ASC NULLS LAST,
          CASE WHEN v_sort = 'author' THEN lower(f.author) END ASC NULLS LAST,
          CASE WHEN v_sort = 'bestseller' THEN f.sales_count END DESC NULLS LAST,
          CASE WHEN v_sort = 'recommended' THEN f.is_recommended END DESC NULLS LAST,
          CASE WHEN v_sort = 'relevance' AND v_rank_text IS NOT NULL THEN
            CASE
              WHEN lower(f.title) = lower(v_rank_text) THEN 0
              WHEN strpos(lower(f.title), lower(v_rank_text)) = 1 THEN 1
              WHEN strpos(lower(f.title), lower(v_rank_text)) > 1 THEN 2
              WHEN strpos(lower(f.title), lower(split_part(v_rank_text, ' ', 1))) > 0 THEN 3
              WHEN f.exact_hit THEN 4
              WHEN private.kutadgu_search_match(f.title, v_search) THEN 5
              ELSE 6
            END
          END ASC NULLS LAST,
          CASE WHEN v_sort IN ('new', 'bestseller', 'recommended', 'relevance', 'discover') THEN f.created_at END DESC NULLS LAST,
          f.unit_id
      ) AS catalog_ordinal
    FROM filtered AS f
  ),
  page AS (
    SELECT * FROM ordered
    WHERE catalog_ordinal > v_offset AND catalog_ordinal <= v_offset + v_limit
  )
  SELECT
    (SELECT count(*) FROM filtered),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'unit_id', p.unit_id,
        'unit_key', p.unit_id,
        'kind', p.kind,
        'id', coalesce(p.book_id, p.representative_book_id),
        'book_id', p.book_id,
        'group_id', p.group_id,
        'slug', p.slug,
        'group_slug', CASE WHEN p.kind = 'group' THEN p.slug ELSE NULL END,
        'title', p.title,
        'author', p.author,
        'category', p.category,
        'source', p.source,
        'description', p.description,
        'price', p.price,
        'complete_set_price', p.complete_set_price,
        'set_price', p.set_price,
        'effective_set_price', p.set_price,
        'image_url', p.image_url,
        'stock', p.stock,
        'stock_status', p.stock_status,
        'sold_as_set_only', coalesce((
          SELECT g.sold_as_set_only FROM public.book_volume_groups AS g WHERE g.id = p.group_id
        ), false),
        'representative_book_id', p.representative_book_id,
        'member_count', p.member_count,
        'member_book_ids', to_jsonb(p.member_book_ids),
        'is_active', true,
        'is_new', p.is_new,
        'is_featured', p.is_featured,
        'is_recommended', p.is_recommended,
        'is_bestseller', p.is_bestseller,
        'sales_count', p.sales_count,
        'created_at', p.created_at,
        'updated_at', p.updated_at
      ) ORDER BY p.catalog_ordinal
    ), '[]'::jsonb)
  INTO v_total, v_items
  FROM page AS p;

  RETURN jsonb_build_object(
    'total', v_total,
    'offset', v_offset,
    'limit', v_limit,
    'has_more', v_offset + jsonb_array_length(v_items) < v_total,
    'items', v_items
  );
END;
$function$;

-- Admin: add a book to a set by ISBN.
CREATE OR REPLACE FUNCTION public.admin_preview_book_volume_members(
  p_book_id bigint DEFAULT NULL,
  p_isbn text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $admin_preview$
DECLARE
  v_isbn text := nullif(btrim(coalesce(p_isbn, '')), '');
BEGIN
  IF coalesce(public.is_kutadgu_admin(), false) IS NOT TRUE
     OR (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Admin AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF p_book_id IS NULL AND v_isbn IS NULL THEN
    RAISE EXCEPTION 'book_id_or_isbn_required' USING ERRCODE = '22023';
  END IF;
  IF p_book_id IS NOT NULL AND p_book_id < 1 THEN
    RAISE EXCEPTION 'invalid_book_id' USING ERRCODE = '22023';
  END IF;
  IF v_isbn IS NOT NULL AND char_length(v_isbn) > 32 THEN
    RAISE EXCEPTION 'invalid_isbn' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(
      jsonb_build_object(
        'book_id', b.id,
        'isbn', b.isbn,
        'title', b.title,
        'author', b.author,
        'price', b.price,
        'image_url', b.image_url,
        'stock', b.stock,
        'stock_status', b.stock_status,
        'url', '/book/' || b.id::text,
        'is_active', b.is_active,
        'submission_status', b.submission_status,
        'group_id', m.group_id,
        'position', m.position,
        'volume_label', m.volume_label,
        'group_slug', g.slug,
        'group_title', g.title,
        'group_revision', g.revision,
        'group_is_public', g.is_public
      )
      ORDER BY b.id
    )
    FROM public.books AS b
    LEFT JOIN public.book_volume_group_members AS m ON m.book_id = b.id
    LEFT JOIN public.book_volume_groups AS g ON g.id = m.group_id
    WHERE (p_book_id IS NOT NULL AND b.id = p_book_id)
       OR (v_isbn IS NOT NULL AND (
         b.isbn = v_isbn
         OR upper(regexp_replace(coalesce(b.isbn, ''), '[^0-9Xx]', '', 'g'))
            = ANY (private.kutadgu_isbn_forms(v_isbn))
       ))
  ), '[]'::jsonb);
END;
$admin_preview$;

-- Admin: searched words the bookshop does not have.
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

COMMIT;
