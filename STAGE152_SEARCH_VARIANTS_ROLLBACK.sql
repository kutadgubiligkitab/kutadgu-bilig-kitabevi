-- Rollback of STAGE152_SEARCH_VARIANTS.sql: restores the previous public.query_public_book_catalog
-- (exact-text match over title, author, category, source, ISBN; no spelling variants, no translator/publisher)
-- and drops the helper. Grants on the function are kept by CREATE OR REPLACE.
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
BEGIN
  IF p_query IS NULL OR jsonb_typeof(p_query) <> 'object' THEN
    RAISE EXCEPTION 'invalid_catalog_query' USING ERRCODE = '22023';
  END IF;
  v_search := nullif(btrim(coalesce(p_query->>'search', '')), '');
  v_rank_text := nullif(regexp_replace(replace(coalesce(v_search, ''), '%', ' '), '[[:space:]]+', ' ', 'g'), '');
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
  filtered AS MATERIALIZED (
    SELECT u.*
    FROM units AS u
    WHERE CASE
      WHEN v_search IS NULL THEN true
      ELSE concat_ws(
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
      ) ILIKE '%' || v_search || '%'
    END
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
              ELSE 4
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

DROP FUNCTION IF EXISTS private.kutadgu_search_key(text);
DROP FUNCTION IF EXISTS private.kutadgu_search_match(text, text);
