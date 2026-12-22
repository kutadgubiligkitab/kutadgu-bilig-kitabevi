-- Stage 160 — a set can be sold only as a whole («ئايرىم سېتىلمايدۇ»).
-- MANUAL / REVIEWED APPLY ONLY. Do not run from the application or CI.
--
-- One new column, off for every existing set. No price, stock, order, payment,
-- member or cart row is changed by this migration.
--
-- While a set has the switch on (and is public and active):
--   * list_public_set_only_volumes() names its volumes for the website and app
--   * quote_book_volume_cart refuses one of its volumes as a single line
--   * a new order with one of its volumes as a single line is refused
--   * member_cart_items does not save a new line for one of its volumes. The
--     insert is skipped without an error so an older app keeps syncing the rest
--     of the cart. Lines already saved stay until the member removes them.
--   * the whole set is bought as a 'set' line, priced as before
--
-- The replaced functions are the live definitions plus the lines for the switch.
-- Rollback: STAGE160_SET_SOLD_WHOLE_ROLLBACK.sql.

BEGIN;

ALTER TABLE public.book_volume_groups
  ADD COLUMN IF NOT EXISTS sold_as_set_only boolean NOT NULL DEFAULT false;

-- The set a book belongs to, when that book may not be sold on its own.
CREATE OR REPLACE FUNCTION private.kutadgu_set_only_group(p_book_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $set_only_group$
  SELECT g.id
  FROM public.book_volume_group_members AS m
  JOIN public.book_volume_groups AS g ON g.id = m.group_id
  WHERE m.book_id = p_book_id
    AND g.sold_as_set_only
    AND g.is_public
    AND g.is_active;
$set_only_group$;
REVOKE ALL ON FUNCTION private.kutadgu_set_only_group(bigint)
  FROM PUBLIC, anon, authenticated, service_role;

-- Public read. public_slug is null while the set page is not listed.
CREATE OR REPLACE FUNCTION public.list_public_set_only_volumes()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $set_only_volumes$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'book_id', m.book_id,
    'group_id', g.id,
    'title', g.title,
    'public_slug', CASE WHEN listed.group_id IS NOT NULL THEN g.public_slug END
  ) ORDER BY g.id, m.position), '[]'::jsonb)
  FROM public.book_volume_groups AS g
  JOIN public.book_volume_group_members AS m ON m.group_id = g.id
  LEFT JOIN private.kutadgu_public_volume_groups() AS listed ON listed.group_id = g.id
  WHERE g.sold_as_set_only
    AND g.is_public
    AND g.is_active;
$set_only_volumes$;
REVOKE ALL ON FUNCTION public.list_public_set_only_volumes()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_set_only_volumes() TO anon, authenticated;

-- Set page read: adds sold_as_set_only.
CREATE OR REPLACE FUNCTION private.kutadgu_public_volume_group_json(p_group_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $group_json$
  SELECT jsonb_build_object(
    'id', vg.group_id,
    'group_id', vg.group_id,
    'unit_id', 'group:' || vg.group_id::text,
    'kind', 'group',
    'slug', vg.slug,
    'title', vg.title,
    'author', vg.author,
    'category', vg.category,
    'source', vg.source,
    'description', vg.description,
    'price', vg.lowest_price,
    'lowest_member_price', vg.lowest_price,
    'complete_set_price', vg.complete_set_price,
    'set_price', vg.set_price,
    'effective_set_price', vg.set_price,
    'revision', vg.revision,
    'quote_revision', public.kutadgu_book_volume_quote_revision(vg.group_id),
    'sold_as_set_only', (
      SELECT g.sold_as_set_only FROM public.book_volume_groups AS g WHERE g.id = vg.group_id
    ),
    'representative_book_id', vg.representative_book_id,
    'image_url', vg.representative_image_url,
    'member_count', vg.member_count,
    'member_book_ids', to_jsonb(vg.member_book_ids),
    'created_at', vg.created_at,
    'updated_at', vg.updated_at,
    'members', (
      SELECT jsonb_agg(
        jsonb_build_object(
          'book_id', b.id,
          'position', m.position,
          'volume_label', m.volume_label,
          'title', b.title,
          'author', b.author,
          'price', b.price,
          'image_url', b.image_url,
          'stock', b.stock,
          'stock_status', b.stock_status,
          'pages', b.pages,
          'is_active', b.is_active
        )
        ORDER BY m.position
      )
      FROM public.book_volume_group_members AS m
      JOIN public.books AS b ON b.id = m.book_id
      WHERE m.group_id = vg.group_id
    )
  )
  FROM private.kutadgu_public_volume_groups() AS vg
  WHERE vg.group_id = p_group_id;
$group_json$;

-- Set catalog list: adds sold_as_set_only.
CREATE OR REPLACE FUNCTION public.list_public_book_volume_catalog(
  p_search text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_source text DEFAULT NULL,
  p_min_price numeric DEFAULT NULL,
  p_max_price numeric DEFAULT NULL,
  p_featured boolean DEFAULT false,
  p_recommended boolean DEFAULT false,
  p_bestseller boolean DEFAULT false,
  p_new_only boolean DEFAULT false,
  p_sort text DEFAULT 'new',
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 24
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $catalog$
DECLARE
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_source text := nullif(btrim(coalesce(p_source, '')), '');
  v_sort text := lower(btrim(coalesce(p_sort, 'new')));
  v_offset integer := coalesce(p_offset, 0);
  v_limit integer := coalesce(p_limit, 24);
  v_total bigint;
  v_items jsonb;
BEGIN
  IF v_offset < 0 OR v_offset > 1000000 THEN
    RAISE EXCEPTION 'invalid_catalog_offset' USING ERRCODE = '22023';
  END IF;
  IF v_limit < 1 OR v_limit > 100 THEN
    RAISE EXCEPTION 'invalid_catalog_limit' USING ERRCODE = '22023';
  END IF;
  IF p_min_price IS NOT NULL AND p_min_price < 0
     OR p_max_price IS NOT NULL AND p_max_price < 0
     OR p_min_price IS NOT NULL AND p_max_price IS NOT NULL AND p_min_price > p_max_price THEN
    RAISE EXCEPTION 'invalid_catalog_price_range' USING ERRCODE = '22023';
  END IF;
  IF v_sort NOT IN (
    'new', 'title', 'author', 'price_low', 'pricelow', 'price_high',
    'pricehigh', 'bestseller', 'recommended', 'relevance'
  ) THEN
    RAISE EXCEPTION 'invalid_catalog_sort' USING ERRCODE = '22023';
  END IF;

  WITH units AS MATERIALIZED (
    SELECT * FROM private.kutadgu_public_catalog_units()
  ),
  filtered AS MATERIALIZED (
    SELECT u.*
    FROM units AS u
    WHERE (v_search IS NULL OR u.search_text ILIKE '%' || v_search || '%')
      AND (v_category IS NULL OR u.category = v_category)
      AND (v_source IS NULL OR u.source = v_source)
      AND (p_min_price IS NULL OR u.price >= p_min_price)
      AND (p_max_price IS NULL OR u.price <= p_max_price)
      AND (coalesce(p_featured, false) IS NOT TRUE OR u.is_featured)
      AND (coalesce(p_recommended, false) IS NOT TRUE OR u.is_recommended)
      AND (coalesce(p_bestseller, false) IS NOT TRUE OR u.is_bestseller)
      AND (coalesce(p_new_only, false) IS NOT TRUE OR u.is_new)
  ),
  ordered AS (
    SELECT
      f.*,
      row_number() OVER (
        ORDER BY
          CASE WHEN v_sort IN ('price_low', 'pricelow') THEN f.price END ASC NULLS LAST,
          CASE WHEN v_sort IN ('price_high', 'pricehigh') THEN f.price END DESC NULLS LAST,
          CASE WHEN v_sort = 'title' THEN lower(f.title) END ASC NULLS LAST,
          CASE WHEN v_sort = 'author' THEN lower(f.author) END ASC NULLS LAST,
          CASE WHEN v_sort = 'bestseller' THEN f.is_bestseller END DESC NULLS LAST,
          CASE WHEN v_sort = 'bestseller' THEN f.sales_count END DESC NULLS LAST,
          CASE WHEN v_sort = 'recommended' THEN f.is_recommended END DESC NULLS LAST,
          CASE WHEN v_sort = 'relevance' AND v_search IS NOT NULL
            THEN lower(f.title) = lower(v_search) END DESC NULLS LAST,
          CASE WHEN v_sort IN ('new', 'bestseller', 'recommended', 'relevance')
            THEN f.created_at END DESC NULLS LAST,
          f.unit_id ASC
      ) AS catalog_ordinal
    FROM filtered AS f
  ),
  page AS (
    SELECT *
    FROM ordered
    WHERE catalog_ordinal > v_offset
      AND catalog_ordinal <= v_offset + v_limit
  )
  SELECT
    (SELECT count(*) FROM filtered),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'unit_id', p.unit_id,
        'kind', p.kind,
        'id', coalesce(p.book_id, p.group_id),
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
        'lowest_member_price', p.price,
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
        'is_new', p.is_new,
        'is_featured', p.is_featured,
        'is_recommended', p.is_recommended,
        'is_bestseller', p.is_bestseller,
        'sales_count', p.sales_count,
        'created_at', p.created_at,
        'updated_at', p.updated_at
      )
      ORDER BY p.catalog_ordinal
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
$catalog$;

-- Public catalog search: adds sold_as_set_only.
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
        AND regexp_replace(coalesce(h.hay_text, ''), '[^0-9Xx]', '', 'g') ILIKE '%' || v_isbn_digits || '%') AS isbn_hit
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

-- Price quote: refuses a single volume of such a set.
CREATE OR REPLACE FUNCTION public.quote_book_volume_cart(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $quote$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_expires timestamptz;
  v_n integer;
  v_i integer;
  v_input jsonb;
  v_kind text;
  v_qty integer;
  v_id_text text;
  v_book_id bigint;
  v_group_id bigint;
  v_book public.books%rowtype;
  v_group public.book_volume_groups%rowtype;
  v_members integer;
  v_components jsonb;
  v_items jsonb := '[]'::jsonb;
  v_unit numeric(12,2);
  v_line numeric(12,2);
  v_total numeric(12,2) := 0;
  v_total_qty integer := 0;
  v_revision text;
  v_inventory record;
  v_fingerprint text;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'invalid_items' USING ERRCODE = '22023';
  END IF;
  v_n := jsonb_array_length(p_items);
  IF v_n < 1 THEN
    RAISE EXCEPTION 'empty_items' USING ERRCODE = '22023';
  END IF;
  IF v_n > 50 THEN
    RAISE EXCEPTION 'too_many_items' USING ERRCODE = '22023';
  END IF;
  v_expires := v_now + interval '5 minutes';

  FOR v_i IN 0 .. v_n - 1 LOOP
    v_input := p_items->v_i;
    IF jsonb_typeof(v_input) <> 'object' THEN
      RAISE EXCEPTION 'invalid_items' USING ERRCODE = '22023';
    END IF;
    v_kind := lower(btrim(coalesce(v_input->>'kind', 'book')));
    IF coalesce(v_input->>'qty', '') !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = '22023';
    END IF;
    v_qty := (v_input->>'qty')::integer;
    IF v_qty NOT BETWEEN 1 AND 99 THEN
      RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = '22023';
    END IF;

    IF v_kind = 'book' THEN
      v_id_text := btrim(coalesce(v_input->>'book_id', v_input->>'id', ''));
      IF v_id_text !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'invalid_book_id' USING ERRCODE = '22023';
      END IF;
      v_book_id := v_id_text::bigint;
      SELECT * INTO v_book
      FROM public.books
      WHERE id = v_book_id
        AND is_active
        AND submission_status = 'approved';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'book_not_found' USING ERRCODE = 'P0002';
      END IF;
      IF private.kutadgu_set_only_group(v_book.id) IS NOT NULL THEN
        RAISE EXCEPTION 'volume_sold_as_set_only'
          USING ERRCODE = '55000', DETAIL = 'book_id=' || v_book.id::text;
      END IF;
      IF v_book.price IS NULL OR v_book.price < 0 THEN
        RAISE EXCEPTION 'invalid_book_price' USING ERRCODE = '22023';
      END IF;
      v_unit := v_book.price;
      v_line := round(v_unit * v_qty, 2);
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'kind', 'book',
        'schema_version', 1,
        'book_id', v_book.id,
        'title', coalesce(v_book.title, ''),
        'author', coalesce(v_book.author, ''),
        'price', v_unit,
        'qty', v_qty,
        'physical_qty', v_qty,
        'line_total', v_line
      ));
      v_total := v_total + v_line;
      v_total_qty := v_total_qty + v_qty;
    ELSIF v_kind = 'set' THEN
      v_id_text := btrim(coalesce(v_input->>'group_id', ''));
      IF v_id_text !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'invalid_group_id' USING ERRCODE = '22023';
      END IF;
      v_group_id := v_id_text::bigint;
      SELECT * INTO v_group
      FROM public.book_volume_groups
      WHERE id = v_group_id AND is_public AND is_active;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'volume_group_not_found' USING ERRCODE = 'P0002';
      END IF;

      SELECT count(*)::integer,
             coalesce(jsonb_agg(jsonb_build_object(
               'book_id', b.id,
               'position', m.position,
               'volume_label', m.volume_label,
               'title', b.title,
               'author', b.author,
               'price', b.price,
               'qty', v_qty,
               'image_url', b.image_url
             ) ORDER BY m.position), '[]'::jsonb),
             CASE
               WHEN v_group.complete_set_price IS NOT NULL THEN v_group.complete_set_price
               ELSE sum(b.price)
             END
      INTO v_members, v_components, v_unit
      FROM public.book_volume_group_members AS m
      JOIN public.books AS b ON b.id = m.book_id
      WHERE m.group_id = v_group_id
        AND b.is_active
        AND b.submission_status = 'approved'
        AND b.price IS NOT NULL
        AND b.price >= 0;

      IF v_members NOT BETWEEN 2 AND 100
         OR v_members <> (SELECT count(*) FROM public.book_volume_group_members WHERE group_id = v_group_id) THEN
        RAISE EXCEPTION 'volume_group_unavailable' USING ERRCODE = '55000';
      END IF;
      v_revision := public.kutadgu_book_volume_quote_revision(v_group_id);
      v_line := round(v_unit * v_qty, 2);
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'kind', 'set',
        'schema_version', 1,
        'group_id', v_group.id,
        'group_revision', v_group.revision,
        'quote_revision', v_revision,
        'title', v_group.title,
        'author', v_group.author,
        'price', v_unit,
        'price_source', CASE WHEN v_group.complete_set_price IS NULL THEN 'sum' ELSE 'explicit' END,
        'qty', v_qty,
        'physical_qty', v_members * v_qty,
        'line_total', v_line,
        'components', v_components
      ));
      v_total := v_total + v_line;
      v_total_qty := v_total_qty + (v_members * v_qty);
    ELSE
      RAISE EXCEPTION 'unsupported_item_kind' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  FOR v_inventory IN
    SELECT inventory.book_id, inventory.qty, b.stock, b.stock_status
    FROM public.kutadgu_order_inventory_lines(v_items) AS inventory
    LEFT JOIN public.books AS b ON b.id = inventory.book_id
    ORDER BY inventory.book_id
  LOOP
    IF v_inventory.stock IS NULL THEN
      RAISE EXCEPTION 'stock_unconfigured'
        USING DETAIL = 'book_id=' || v_inventory.book_id::text;
    END IF;
    IF btrim(coalesce(v_inventory.stock_status, '')) = 'out_of_stock'
       OR v_inventory.stock < v_inventory.qty THEN
      RAISE EXCEPTION 'insufficient_stock'
        USING DETAIL = 'book_id=' || v_inventory.book_id::text ||
                       ' requested=' || v_inventory.qty::text ||
                       ' available=' || v_inventory.stock::text,
              HINT = 'not_enough_stock';
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM public.kutadgu_order_inventory_lines(v_items)) < 1 THEN
    RAISE EXCEPTION 'empty_items' USING ERRCODE = '22023';
  END IF;
  v_fingerprint := md5(v_items::text || '|' || v_total::text || '|' || v_total_qty::text);
  RETURN jsonb_build_object(
    'schema_version', 1,
    'quoted_at', v_now,
    'expires_at', v_expires,
    'fingerprint', v_fingerprint,
    'items', v_items,
    'total', v_total,
    'total_qty', v_total_qty
  );
END;
$quote$;

-- Admin set read: returns the switch.
CREATE OR REPLACE FUNCTION public.admin_get_book_volume_group(p_group_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $admin_get$
DECLARE
  v_result jsonb;
BEGIN
  IF coalesce(public.is_kutadgu_admin(), false) IS NOT TRUE
     OR (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Admin AAL2 required' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id', g.id,
    'slug', g.slug,
    'title', g.title,
    'author', g.author,
    'category', g.category,
    'source', g.source,
    'description', g.description,
    'complete_set_price', g.complete_set_price,
    'representative_book_id', g.representative_book_id,
    'is_active', g.is_active,
    'is_public', g.is_public,
    'sold_as_set_only', g.sold_as_set_only,
    'revision', g.revision,
    'quote_revision', public.kutadgu_book_volume_quote_revision(g.id),
    'members', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'book_id', b.id,
        'position', m.position,
        'volume_label', m.volume_label,
        'title', b.title,
        'author', b.author,
        'price', b.price,
        'stock', b.stock,
        'stock_status', b.stock_status,
        'image_url', b.image_url,
        'is_active', b.is_active
      ) ORDER BY m.position)
      FROM public.book_volume_group_members AS m
      JOIN public.books AS b ON b.id = m.book_id
      WHERE m.group_id = g.id
    ), '[]'::jsonb)
  ) INTO v_result
  FROM public.book_volume_groups AS g
  WHERE g.id = p_group_id;

  RETURN v_result;
END;
$admin_get$;

-- Admin set save: writes the switch when the payload names it.
CREATE OR REPLACE FUNCTION public.admin_save_book_set(
  p_request_id uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $save_set$
DECLARE
  -- columns a volume payload may write
  c_fields constant text[] := ARRAY[
    'title','price','stock','stock_status','isbn','pages','publish_year','cover_type','book_size',
    'interior_print_type','description','source','category','image_url','cover_sha256','cover_dhash',
    'gallery_images','is_new','is_recommended'];
  c_image_re constant text := '^https://www\.kutadgubilik\.com/__r2/book-covers/[A-Za-z0-9._/%-]+\.(webp|jpg|jpeg|png)$';
  v_hash text;
  v_rows integer;
  v_done_group bigint;
  v_done_hash text;
  v_group public.book_volume_groups%rowtype;
  v_group_id bigint;
  v_creating boolean;
  v_visible boolean;
  v_public boolean;
  v_set_only boolean;
  v_switch_on boolean := false;
  v_switch_off boolean := false;
  v_group_in jsonb;
  v_title text;
  v_author text;
  v_category text;
  v_source text;
  v_description text;
  v_count integer;
  v_position integer;
  v_volume jsonb;
  v_fields jsonb;
  v_credits jsonb;
  v_book public.books%rowtype;
  v_book_id bigint;
  v_new boolean;
  v_price numeric;
  v_isbn text;
  v_url text;
  v_item jsonb;
  v_cols text;
  v_from text;
  v_existing_ids bigint[] := ARRAY[]::bigint[];
  v_old_ids bigint[] := ARRAY[]::bigint[];
  v_old_first bigint;
  v_book_ids bigint[] := ARRAY[]::bigint[];
  v_new_ids bigint[] := ARRAY[]::bigint[];
  v_attached_ids bigint[] := ARRAY[]::bigint[];
  v_members jsonb := '[]'::jsonb;
  v_representative bigint;
  v_slug text;
  v_saved jsonb;
BEGIN
  IF coalesce(public.is_kutadgu_admin(), false) IS NOT TRUE
     OR (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Admin AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(p_payload->'volumes') IS DISTINCT FROM 'array'
     OR jsonb_typeof(coalesce(p_payload->'group', '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'invalid_set_payload' USING ERRCODE = '22023';
  END IF;

  -- One request id saves once. A second call with the same id waits for the
  -- first, then returns the saved set. A failed call leaves no row behind.
  v_hash := md5(p_payload::text);
  INSERT INTO public.book_volume_series_requests (request_id, payload_sha256, group_id)
  VALUES (p_request_id, v_hash, NULL)
  ON CONFLICT (request_id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    SELECT group_id, payload_sha256 INTO v_done_group, v_done_hash
    FROM public.book_volume_series_requests WHERE request_id = p_request_id;
    IF v_done_group IS NULL OR v_done_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'idempotency_payload_mismatch' USING ERRCODE = '23505';
    END IF;
    RETURN public.admin_get_book_volume_group(v_done_group) || jsonb_build_object('replayed', true);
  END IF;

  v_count := jsonb_array_length(p_payload->'volumes');
  IF v_count < 2 OR v_count > 100 THEN
    RAISE EXCEPTION 'invalid_volume_count' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payload->'volumes') AS e(value)
             WHERE jsonb_typeof(e.value) <> 'object'
                OR jsonb_typeof(coalesce(e.value->'fields', '{}'::jsonb)) <> 'object'
                OR coalesce(jsonb_typeof(e.value->'credits'), 'null') NOT IN ('object', 'null')
                OR coalesce(e.value->>'book_id', '1') !~ '^[1-9][0-9]{0,17}$') THEN
    RAISE EXCEPTION 'invalid_set_volume' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg((e.value->>'book_id')::bigint), ARRAY[]::bigint[])
  INTO v_existing_ids
  FROM jsonb_array_elements(p_payload->'volumes') AS e(value)
  WHERE e.value->>'book_id' IS NOT NULL;
  IF (SELECT count(DISTINCT x) FROM unnest(v_existing_ids) AS x) <> cardinality(v_existing_ids) THEN
    RAISE EXCEPTION 'duplicate_volume_book' USING ERRCODE = '23505';
  END IF;

  v_creating := p_payload->>'group_id' IS NULL;
  v_visible := (p_payload->>'visible')::boolean;
  -- absent: a new set is sold by volume too, an existing set keeps its setting
  v_set_only := (p_payload->>'sold_as_set_only')::boolean;
  v_group_in := coalesce(p_payload->'group', '{}'::jsonb);

  IF v_creating THEN
    v_public := coalesce(v_visible, true);
  ELSE
    v_group_id := (p_payload->>'group_id')::bigint;
    SELECT * INTO v_group FROM public.book_volume_groups WHERE id = v_group_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'volume_group_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF (p_payload->>'expected_revision')::bigint IS DISTINCT FROM v_group.revision THEN
      RAISE EXCEPTION 'stale_volume_group_revision' USING ERRCODE = '40001';
    END IF;
    v_public := coalesce(v_visible, v_group.is_public);
    v_switch_on := v_public AND NOT v_group.is_public;
    v_switch_off := NOT v_public AND v_group.is_public;
    SELECT coalesce(array_agg(m.book_id ORDER BY m.position), ARRAY[]::bigint[])
    INTO v_old_ids
    FROM public.book_volume_group_members AS m WHERE m.group_id = v_group_id;
    v_old_first := v_old_ids[1];
  END IF;

  v_title := btrim(coalesce(CASE WHEN v_group_in ? 'title' THEN v_group_in->>'title' ELSE v_group.title END, ''));
  v_author := left(btrim(coalesce(CASE WHEN v_group_in ? 'author' THEN v_group_in->>'author' ELSE v_group.author END, '')), 500);
  v_category := left(btrim(coalesce(CASE WHEN v_group_in ? 'category' THEN v_group_in->>'category' ELSE v_group.category END, '')), 200);
  v_source := left(btrim(coalesce(CASE WHEN v_group_in ? 'source' THEN v_group_in->>'source' ELSE v_group.source END, '')), 300);
  v_description := left(btrim(coalesce(CASE WHEN v_group_in ? 'description' THEN v_group_in->>'description' ELSE v_group.description END, '')), 10000);
  IF char_length(v_title) < 1 OR char_length(v_title) > 500 THEN
    RAISE EXCEPTION 'invalid_set_title' USING ERRCODE = '22023';
  END IF;
  IF v_creating AND (v_category = '' OR v_source !~ '^[a-z0-9.-]+\.html$') THEN
    RAISE EXCEPTION 'invalid_set_category' USING ERRCODE = '22023';
  END IF;

  -- Lock every existing book once, in id order.
  PERFORM 1 FROM public.books AS b
  WHERE b.id = ANY (v_existing_ids || v_old_ids)
  ORDER BY b.id
  FOR UPDATE;

  FOR v_volume, v_position IN
    SELECT value, ordinality::integer FROM jsonb_array_elements(p_payload->'volumes') WITH ORDINALITY
  LOOP
    v_new := v_volume->>'book_id' IS NULL;
    v_fields := coalesce(v_volume->'fields', '{}'::jsonb);
    v_credits := CASE WHEN jsonb_typeof(v_volume->'credits') = 'object' THEN v_volume->'credits' ELSE '{}'::jsonb END;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_fields) AS k(name) WHERE k.name <> ALL (c_fields)) THEN
      RAISE EXCEPTION 'invalid_set_field' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
    END IF;

    IF v_new THEN
      v_book := NULL;
      IF NOT v_fields ? 'title' OR btrim(coalesce(v_fields->>'title', '')) = '' THEN
        v_fields := v_fields || jsonb_build_object('title', left(v_title || ' ' || v_position || '. قىسىم', 500));
      END IF;
      IF NOT v_fields ? 'price' OR NOT v_fields ? 'image_url' THEN
        RAISE EXCEPTION 'volume_price_and_cover_required' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
      IF v_credits->'authors' IS NULL THEN
        RAISE EXCEPTION 'volume_author_required' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
    ELSE
      v_book_id := (v_volume->>'book_id')::bigint;
      SELECT * INTO v_book FROM public.books WHERE id = v_book_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'volume_book_not_found' USING ERRCODE = '23503', DETAIL = 'position=' || v_position;
      END IF;
      IF NOT (v_book_id = ANY (v_old_ids)) THEN
        IF v_book.submission_status NOT IN ('approved', 'series_draft') THEN
          RAISE EXCEPTION 'volume_book_not_approved' USING ERRCODE = '55000', DETAIL = 'position=' || v_position;
        END IF;
        v_attached_ids := v_attached_ids || v_book_id;
      END IF;
    END IF;

    IF v_fields ? 'title' AND (btrim(coalesce(v_fields->>'title', '')) = '' OR char_length(v_fields->>'title') > 500) THEN
      RAISE EXCEPTION 'invalid_volume_title' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
    END IF;
    IF v_fields ? 'price' THEN
      IF coalesce(v_fields->>'price', '') !~ '^[0-9]{1,9}(\.[0-9]{1,2})?$' THEN
        RAISE EXCEPTION 'invalid_volume_price' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
      v_price := (v_fields->>'price')::numeric;
      IF v_new THEN
        v_fields := v_fields || jsonb_build_object('original_price', v_price);
      ELSIF v_book.original_price IS NULL AND v_price IS DISTINCT FROM v_book.price THEN
        v_fields := v_fields || jsonb_build_object('original_price', v_price);
      END IF;
    END IF;
    IF v_fields ? 'stock' AND coalesce(v_fields->>'stock', '') !~ '^[0-9]{1,7}$' THEN
      RAISE EXCEPTION 'invalid_volume_stock' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
    END IF;
    IF v_fields ? 'isbn' THEN
      v_isbn := upper(regexp_replace(coalesce(v_fields->>'isbn', ''), '[^0-9Xx]', '', 'g'));
      IF v_isbn <> '' AND char_length(v_isbn) NOT IN (10, 13) THEN
        RAISE EXCEPTION 'invalid_volume_isbn' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
      v_fields := v_fields || jsonb_build_object('isbn', v_isbn);
    END IF;
    IF v_fields ? 'description' AND char_length(coalesce(v_fields->>'description', '')) > 10000 THEN
      RAISE EXCEPTION 'invalid_volume_description' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
    END IF;
    IF v_fields ? 'interior_print_type' THEN
      v_fields := v_fields || jsonb_build_object('is_color_print', coalesce(v_fields->>'interior_print_type', '') = 'color');
    END IF;

    IF v_fields ? 'image_url' THEN
      v_url := coalesce(v_fields->>'image_url', '');
      IF v_url !~ c_image_re OR position('..' IN v_url) > 0 THEN
        RAISE EXCEPTION 'invalid_volume_cover' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_url, 0));
      IF EXISTS (SELECT 1 FROM public.books AS b WHERE b.image_url = v_url AND b.id IS DISTINCT FROM v_book.id) THEN
        RAISE EXCEPTION 'volume_cover_already_used' USING ERRCODE = '23505', DETAIL = 'position=' || v_position;
      END IF;
      -- the same picture file may not serve two books
      IF v_fields->>'cover_sha256' IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.books AS b
           WHERE b.cover_sha256 = v_fields->>'cover_sha256' AND b.id IS DISTINCT FROM v_book.id) THEN
        RAISE EXCEPTION 'volume_cover_already_used' USING ERRCODE = '23505', DETAIL = 'position=' || v_position;
      END IF;
      -- volumes of one set often look alike; an equal visual hash is simply not stored
      IF v_fields->>'cover_dhash' IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.books AS b
           WHERE b.cover_dhash = v_fields->>'cover_dhash' AND b.id IS DISTINCT FROM v_book.id) THEN
        v_fields := v_fields - 'cover_dhash';
      END IF;
      v_fields := jsonb_build_object('cover_sha256', NULL, 'cover_dhash', NULL) || v_fields;
    ELSE
      v_fields := v_fields - 'cover_sha256' - 'cover_dhash';
    END IF;

    IF v_fields ? 'gallery_images' THEN
      IF jsonb_typeof(v_fields->'gallery_images') <> 'array' OR jsonb_array_length(v_fields->'gallery_images') > 4 THEN
        RAISE EXCEPTION 'invalid_volume_gallery' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
      END IF;
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_fields->'gallery_images') LOOP
        IF jsonb_typeof(v_item) <> 'string'
           OR ((v_item #>> '{}') !~ c_image_re AND NOT coalesce(v_book.gallery_images, '[]'::jsonb) @> jsonb_build_array(v_item)) THEN
          RAISE EXCEPTION 'invalid_volume_gallery' USING ERRCODE = '22023', DETAIL = 'position=' || v_position;
        END IF;
      END LOOP;
    END IF;

    IF v_new THEN
      v_fields := v_fields || jsonb_build_object(
        'is_active', v_public,
        'submission_status', CASE WHEN v_public THEN 'approved' ELSE 'series_draft' END
      );
      IF NOT v_fields ? 'stock' THEN v_fields := v_fields || '{"stock":0}'::jsonb; END IF;
      IF NOT v_fields ? 'source' THEN v_fields := v_fields || jsonb_build_object('source', v_source, 'category', v_category); END IF;
      IF NOT v_fields ? 'isbn' THEN v_fields := v_fields || '{"isbn":""}'::jsonb; END IF;
      IF NOT v_fields ? 'gallery_images' THEN v_fields := v_fields || '{"gallery_images":[]}'::jsonb; END IF;
      IF NOT v_fields ? 'is_new' THEN v_fields := v_fields || '{"is_new":false}'::jsonb; END IF;
      IF NOT v_fields ? 'is_recommended' THEN v_fields := v_fields || '{"is_recommended":false}'::jsonb; END IF;
    END IF;

    -- write only the columns named in the payload
    SELECT string_agg(quote_ident(k.name), ', ' ORDER BY k.name),
           string_agg('r.' || quote_ident(k.name), ', ' ORDER BY k.name)
    INTO v_cols, v_from
    FROM jsonb_object_keys(v_fields) AS k(name);

    IF v_new THEN
      EXECUTE format(
        'INSERT INTO public.books (%s) SELECT %s FROM jsonb_populate_record(NULL::public.books, $1) AS r RETURNING id',
        v_cols, v_from
      ) INTO v_book_id USING v_fields;
      v_new_ids := v_new_ids || v_book_id;
    ELSIF v_cols IS NOT NULL THEN
      EXECUTE format(
        'UPDATE public.books SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::public.books, $1) AS r) WHERE id = $2',
        v_cols, v_from
      ) USING v_fields, v_book_id;
    END IF;

    -- authors, translators and publisher: only the roles the payload names
    IF v_credits ? 'authors' THEN
      PERFORM public.catalog_write_role_credits(v_book_id, 'author', v_credits->'authors');
    END IF;
    IF v_credits ? 'translators' THEN
      PERFORM public.catalog_write_role_credits(v_book_id, 'translator', v_credits->'translators');
    END IF;
    IF v_credits ? 'publisher' THEN
      PERFORM public.catalog_write_role_credits(v_book_id, 'publisher',
        CASE WHEN btrim(coalesce(v_credits->>'publisher', '')) = '' THEN '[]'::jsonb
             ELSE jsonb_build_array(v_credits->>'publisher') END);
    END IF;

    v_book_ids := v_book_ids || v_book_id;
    v_members := v_members || jsonb_build_array(jsonb_build_object(
      'book_id', v_book_id,
      'position', v_position,
      'volume_label', left(coalesce(nullif(btrim(coalesce(v_volume->>'label', '')), ''), v_position || '-قىسىم'), 120)
    ));
  END LOOP;

  -- A volume taken out of the set stays a book. A never-published draft becomes
  -- an ordinary hidden book so it can be shown later from the book form.
  UPDATE public.books SET submission_status = 'approved'
  WHERE id = ANY (v_old_ids) AND NOT (id = ANY (v_book_ids)) AND submission_status = 'series_draft';

  IF v_switch_off THEN
    UPDATE public.books SET is_active = false
    WHERE id = ANY (v_book_ids) AND is_active;
  ELSIF v_switch_on THEN
    IF EXISTS (SELECT 1 FROM public.books WHERE id = ANY (v_book_ids) AND submission_status IN ('pending', 'rejected')) THEN
      RAISE EXCEPTION 'volume_book_not_approved' USING ERRCODE = '55000';
    END IF;
    UPDATE public.books SET is_active = true, submission_status = 'approved'
    WHERE id = ANY (v_book_ids) AND (NOT is_active OR submission_status <> 'approved');
  END IF;

  -- A public set may only gain volumes that customers can already see.
  IF v_public AND EXISTS (
       SELECT 1 FROM public.books AS b
       WHERE b.id = ANY (CASE WHEN v_creating OR v_switch_on THEN v_book_ids ELSE v_attached_ids || v_new_ids END)
         AND (NOT b.is_active OR b.submission_status <> 'approved' OR b.price IS NULL OR b.price < 0)) THEN
    RAISE EXCEPTION 'volume_book_hidden' USING ERRCODE = '55000';
  END IF;

  -- the cover of the set follows volume 1 unless another volume was chosen before
  IF NOT v_creating AND v_group.representative_book_id IS NOT NULL
     AND v_group.representative_book_id IS DISTINCT FROM v_old_first
     AND v_group.representative_book_id = ANY (v_book_ids) THEN
    v_representative := v_group.representative_book_id;
  ELSE
    v_representative := v_book_ids[1];
  END IF;

  IF v_creating THEN
    v_slug := 'series-' || v_book_ids[1];
    IF EXISTS (SELECT 1 FROM public.book_volume_groups WHERE slug = v_slug OR public_slug = v_slug) THEN
      v_slug := 'series-' || lower(p_request_id::text);
    END IF;
  ELSE
    v_slug := v_group.slug;
  END IF;

  v_saved := public.admin_save_book_volume_group(
    v_group_id,
    CASE WHEN v_creating THEN NULL ELSE v_group.revision END,
    jsonb_build_object(
      'slug', v_slug,
      'title', v_title,
      'author', v_author,
      'category', v_category,
      'source', v_source,
      'description', v_description,
      'complete_set_price', CASE WHEN v_creating THEN NULL ELSE v_group.complete_set_price END,
      'representative_book_id', v_representative,
      'is_active', CASE WHEN v_creating THEN true ELSE v_group.is_active OR v_switch_on END
    ),
    v_members
  );
  v_group_id := (v_saved->>'id')::bigint;

  -- admin_save_book_volume_group leaves the set private; restore the wanted state
  IF v_public THEN
    UPDATE public.book_volume_groups SET is_public = true WHERE id = v_group_id;
  END IF;
  IF v_set_only IS NOT NULL THEN
    UPDATE public.book_volume_groups SET sold_as_set_only = v_set_only
    WHERE id = v_group_id AND sold_as_set_only IS DISTINCT FROM v_set_only;
  END IF;

  UPDATE public.book_volume_series_requests SET group_id = v_group_id WHERE request_id = p_request_id;

  RETURN public.admin_get_book_volume_group(v_group_id)
    || jsonb_build_object('replayed', false, 'created_book_ids', to_jsonb(v_new_ids));
END;
$save_set$;

-- Both order functions insert into public.orders, so one trigger covers them.
-- Existing orders are never checked.
CREATE OR REPLACE FUNCTION private.kutadgu_orders_reject_set_only_volume()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $reject_set_only$
DECLARE
  v_book_id bigint;
BEGIN
  IF jsonb_typeof(NEW.items) = 'array' THEN
    SELECT line.book_id INTO v_book_id
    FROM (
      SELECT CASE
               WHEN coalesce(item.value->>'kind', 'book') <> 'set'
                    AND item.value->>'book_id' ~ '^[1-9][0-9]{0,17}$'
               THEN (item.value->>'book_id')::bigint
             END AS book_id
      FROM jsonb_array_elements(NEW.items) AS item(value)
    ) AS line
    WHERE line.book_id IS NOT NULL
      AND private.kutadgu_set_only_group(line.book_id) IS NOT NULL
    LIMIT 1;
    IF v_book_id IS NOT NULL THEN
      RAISE EXCEPTION 'volume_sold_as_set_only'
        USING ERRCODE = '55000', DETAIL = 'book_id=' || v_book_id::text;
    END IF;
  END IF;
  RETURN NEW;
END;
$reject_set_only$;
REVOKE ALL ON FUNCTION private.kutadgu_orders_reject_set_only_volume()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS orders_reject_set_only_volume ON public.orders;
CREATE TRIGGER orders_reject_set_only_volume
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION private.kutadgu_orders_reject_set_only_volume();

CREATE OR REPLACE FUNCTION private.kutadgu_cart_skip_set_only_volume()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $skip_set_only$
DECLARE
  v_book_id bigint;
BEGIN
  IF NEW.book_id ~ '^[1-9][0-9]{0,17}$' THEN
    v_book_id := NEW.book_id::bigint;
  ELSE
    SELECT b.id INTO v_book_id FROM public.books AS b WHERE b.legacy_id = NEW.book_id LIMIT 1;
  END IF;
  IF v_book_id IS NOT NULL AND private.kutadgu_set_only_group(v_book_id) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$skip_set_only$;
REVOKE ALL ON FUNCTION private.kutadgu_cart_skip_set_only_volume()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS member_cart_items_skip_set_only_volume ON public.member_cart_items;
CREATE TRIGGER member_cart_items_skip_set_only_volume
  BEFORE INSERT OR UPDATE OF book_id ON public.member_cart_items
  FOR EACH ROW EXECUTE FUNCTION private.kutadgu_cart_skip_set_only_volume();

NOTIFY pgrst, 'reload schema';
COMMIT;
