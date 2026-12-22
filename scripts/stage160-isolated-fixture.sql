-- Extra objects for scripts/stage160-isolated-run.sh, loaded after
-- stage158-isolated-fixture.sql and STAGE158. Never run on production.
-- Function bodies are copies of the live definitions (read only).
\set ON_ERROR_STOP on
SET check_function_bodies = off;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE public.test_inactive_members (user_id uuid PRIMARY KEY);
CREATE FUNCTION public.is_member_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
$$ SELECT auth.uid() IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.test_inactive_members WHERE user_id = auth.uid()) $$;
ALTER TABLE public.orders
  ADD COLUMN order_no text UNIQUE, ADD COLUMN user_id uuid, ADD COLUMN status text,
  ADD COLUMN total numeric(12,2), ADD COLUMN total_qty integer, ADD COLUMN customer_name text,
  ADD COLUMN customer_phone text, ADD COLUMN customer_city text, ADD COLUMN customer_address text,
  ADD COLUMN delivery_method text, ADD COLUMN customer_note text;
CREATE TABLE public.member_cart_items (
  user_id uuid NOT NULL, book_id text NOT NULL, quantity integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, book_id));
ALTER TABLE public.member_cart_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cart owner access" ON public.member_cart_items FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.member_cart_items TO authenticated;

CREATE OR REPLACE FUNCTION private.kutadgu_search_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT btrim(regexp_replace(
    translate(
      replace(
        regexp_replace(lower(coalesce(p_text, '')), '[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad\u0640\u064b-\u065f\u0670]', '', 'g'),
        'ئ', ''
      ),
      'يىیےېەهھہكکڭۇۆۈ',
      'ىىىىەەەەەكككووو'
    ),
    '[[:space:].,،;:!?''"«»()\[\]{}_/\\|·•%*+=<>-]+', ' ', 'g'
  ))
$fn$;

CREATE OR REPLACE FUNCTION private.kutadgu_search_match(p_text text, p_query text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT CASE
    WHEN k.q = '' THEN false
    ELSE NOT EXISTS (
      SELECT 1
      FROM unnest(string_to_array(k.q, ' ')) AS w(word)
      WHERE w.word <> ''
        AND CASE
          -- very short words must start a word, so two letters do not match everywhere
          WHEN char_length(w.word) < 3 THEN strpos(' ' || k.t, ' ' || w.word) = 0
          ELSE strpos(k.t, w.word) = 0
        END
    )
  END
  FROM (
    SELECT private.kutadgu_search_key(p_text) AS t, private.kutadgu_search_key(p_query) AS q OFFSET 0
  ) AS k
$fn$;

CREATE OR REPLACE FUNCTION private.kutadgu_public_catalog_units()
RETURNS TABLE(
  unit_id text,
  kind text,
  book_id bigint,
  group_id bigint,
  slug text,
  title text,
  author text,
  category text,
  source text,
  description text,
  price numeric,
  complete_set_price numeric,
  set_price numeric,
  image_url text,
  stock integer,
  stock_status text,
  representative_book_id bigint,
  member_count integer,
  member_book_ids bigint[],
  is_new boolean,
  is_featured boolean,
  is_recommended boolean,
  is_bestseller boolean,
  sales_count bigint,
  created_at timestamptz,
  updated_at timestamptz,
  search_text text
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $units$
  WITH valid_groups AS MATERIALIZED (
    SELECT * FROM private.kutadgu_public_volume_groups()
  )
  SELECT
    'book:' || b.id::text AS unit_id,
    'book'::text AS kind,
    b.id AS book_id,
    NULL::bigint AS group_id,
    nullif(btrim(b.legacy_id), '') AS slug,
    b.title,
    b.author,
    b.category,
    b.source,
    b.description,
    b.price AS price,
    NULL::numeric AS complete_set_price,
    b.price AS set_price,
    b.image_url,
    b.stock,
    b.stock_status,
    b.id AS representative_book_id,
    1 AS member_count,
    ARRAY[b.id]::bigint[] AS member_book_ids,
    b.is_new,
    b.is_featured,
    b.is_recommended,
    b.is_bestseller,
    b.sales_count::bigint,
    b.created_at,
    b.updated_at,
    concat_ws(' ', b.title, b.author, b.category, b.source, b.description, b.isbn) AS search_text
  FROM public.books AS b
  WHERE b.is_active
    AND b.submission_status = 'approved'
    AND b.price IS NOT NULL
    AND b.price >= 0
    AND NOT EXISTS (
      SELECT 1
      FROM public.book_volume_group_members AS m
      JOIN valid_groups AS vg ON vg.group_id = m.group_id
      WHERE m.book_id = b.id
    )

  UNION ALL

  SELECT
    'group:' || vg.group_id::text AS unit_id,
    'group'::text AS kind,
    NULL::bigint AS book_id,
    vg.group_id,
    vg.slug,
    vg.title,
    vg.author,
    vg.category,
    vg.source,
    vg.description,
    vg.lowest_price AS price,
    vg.complete_set_price,
    vg.set_price,
    vg.representative_image_url AS image_url,
    NULL::integer AS stock,
    NULL::text AS stock_status,
    vg.representative_book_id,
    vg.member_count,
    vg.member_book_ids,
    vg.is_new,
    vg.is_featured,
    vg.is_recommended,
    vg.is_bestseller,
    vg.sales_count,
    vg.created_at,
    vg.updated_at,
    vg.search_text
  FROM valid_groups AS vg;
$units$;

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

CREATE OR REPLACE FUNCTION public.get_public_book_volume_group_storefront(
  p_group_id bigint DEFAULT NULL,
  p_slug text DEFAULT NULL,
  p_child_book_id bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $lookup$
DECLARE
  v_slug text := nullif(lower(btrim(coalesce(p_slug, ''))), '');
  v_key_count integer;
  v_group_id bigint;
BEGIN
  v_key_count :=
    CASE WHEN p_group_id IS NULL THEN 0 ELSE 1 END
    + CASE WHEN v_slug IS NULL THEN 0 ELSE 1 END
    + CASE WHEN p_child_book_id IS NULL THEN 0 ELSE 1 END;
  IF v_key_count <> 1 THEN
    RAISE EXCEPTION 'exactly_one_volume_group_lookup_key_required' USING ERRCODE = '22023';
  END IF;
  IF p_group_id IS NOT NULL AND p_group_id < 1
     OR p_child_book_id IS NOT NULL AND p_child_book_id < 1 THEN
    RAISE EXCEPTION 'invalid_volume_group_lookup_key' USING ERRCODE = '22023';
  END IF;

  IF p_group_id IS NOT NULL THEN
    v_group_id := p_group_id;
  ELSIF v_slug IS NOT NULL THEN
    SELECT vg.group_id INTO v_group_id
    FROM private.kutadgu_public_volume_groups() AS vg
    WHERE vg.slug = v_slug;
  ELSE
    SELECT vg.group_id INTO v_group_id
    FROM private.kutadgu_public_volume_groups() AS vg
    JOIN public.book_volume_group_members AS m ON m.group_id = vg.group_id
    WHERE m.book_id = p_child_book_id;
  END IF;

  RETURN private.kutadgu_public_volume_group_json(v_group_id);
END;
$lookup$;

CREATE OR REPLACE FUNCTION public.resolve_public_book_volume_context(p_book_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $resolve$
DECLARE
  v_group jsonb;
  v_child jsonb;
  v_book jsonb;
BEGIN
  IF p_book_id IS NULL OR p_book_id < 1 THEN
    RAISE EXCEPTION 'invalid_book_id' USING ERRCODE = '22023';
  END IF;

  v_group := public.get_public_book_volume_group_storefront(
    p_group_id => NULL,
    p_slug => NULL,
    p_child_book_id => p_book_id
  );
  IF v_group IS NOT NULL THEN
    SELECT member.value INTO v_child
    FROM jsonb_array_elements(v_group->'members') AS member(value)
    WHERE (member.value->>'book_id')::bigint = p_book_id;
    RETURN jsonb_build_object(
      'kind', 'group_child',
      'unit_id', v_group->>'unit_id',
      'book_id', p_book_id,
      'group_id', (v_group->>'group_id')::bigint,
      'position', (v_child->>'position')::integer,
      'book', v_child,
      'group', v_group
    );
  END IF;

  SELECT jsonb_build_object(
    'kind', 'book',
    'unit_id', 'book:' || b.id::text,
    'book_id', b.id,
    'group_id', NULL,
    'book', jsonb_build_object(
      'book_id', b.id,
      'title', b.title,
      'author', b.author,
      'price', b.price,
      'category', b.category,
      'source', b.source,
      'description', b.description,
      'image_url', b.image_url,
      'stock', b.stock,
      'stock_status', b.stock_status
    )
  )
  INTO v_book
  FROM public.books AS b
  WHERE b.id = p_book_id
    AND b.is_active
    AND b.submission_status = 'approved'
    AND b.price IS NOT NULL
    AND b.price >= 0;

  RETURN v_book;
END;
$resolve$;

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

CREATE OR REPLACE FUNCTION public.create_member_volume_order(
  p_order_no text,
  p_quote jsonb,
  p_customer_name text DEFAULT '',
  p_customer_phone text DEFAULT '',
  p_customer_city text DEFAULT '',
  p_customer_address text DEFAULT '',
  p_delivery_method text DEFAULT '',
  p_customer_note text DEFAULT ''
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $create_volume_order$
DECLARE
  v_uid uuid := auth.uid();
  v_order_no text;
  v_submitted_items jsonb;
  v_fresh jsonb;
  v_submitted_fingerprint text;
  v_expires timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF public.is_member_active() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active member required' USING ERRCODE = '42501';
  END IF;
  v_order_no := btrim(coalesce(p_order_no, ''));
  IF v_order_no !~ '^KB-[0-9]{6}-([0-9]{4}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8})$' THEN
    RAISE EXCEPTION 'invalid_order_no' USING ERRCODE = '22023';
  END IF;
  IF p_quote IS NULL OR jsonb_typeof(p_quote) <> 'object'
     OR coalesce((p_quote->>'schema_version')::integer, 0) <> 1
     OR jsonb_typeof(p_quote->'items') <> 'array' THEN
    RAISE EXCEPTION 'invalid_quote' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_expires := (p_quote->>'expires_at')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION 'invalid_quote' USING ERRCODE = '22023';
  END;
  IF v_expires IS NULL OR v_expires <= clock_timestamp()
     OR v_expires > clock_timestamp() + interval '5 minutes 30 seconds' THEN
    RAISE EXCEPTION 'expired_quote' USING ERRCODE = '40001';
  END IF;

  v_submitted_items := p_quote->'items';
  v_submitted_fingerprint := btrim(coalesce(p_quote->>'fingerprint', ''));
  v_fresh := public.quote_book_volume_cart(v_submitted_items);
  IF v_submitted_fingerprint = ''
     OR v_submitted_fingerprint IS DISTINCT FROM v_fresh->>'fingerprint' THEN
    RAISE EXCEPTION 'stale_quote' USING ERRCODE = '40001';
  END IF;

  RETURN QUERY
  INSERT INTO public.orders (
    order_no, user_id, status, items, total, total_qty,
    customer_name, customer_phone, customer_city, customer_address,
    delivery_method, customer_note
  ) VALUES (
    v_order_no,
    v_uid,
    'prepared',
    v_fresh->'items',
    (v_fresh->>'total')::numeric(12,2),
    (v_fresh->>'total_qty')::integer,
    left(btrim(coalesce(p_customer_name, '')), 200),
    left(btrim(coalesce(p_customer_phone, '')), 200),
    left(btrim(coalesce(p_customer_city, '')), 200),
    left(btrim(coalesce(p_customer_address, '')), 500),
    left(btrim(coalesce(p_delivery_method, '')), 200),
    left(btrim(coalesce(p_customer_note, '')), 1000)
  )
  RETURNING *;
END;
$create_volume_order$;

CREATE OR REPLACE FUNCTION public.create_member_order(
  p_order_no text,
  p_items jsonb,
  p_customer_name text default '',
  p_customer_phone text default '',
  p_customer_city text default '',
  p_customer_address text default '',
  p_delivery_method text default '',
  p_customer_note text default ''
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_order_no text;
  v_elem jsonb;
  v_n integer;
  v_i integer;
  v_book_id bigint;
  v_id_text text;
  v_qty integer;
  v_merged integer;
  v_qty_map jsonb := '{}'::jsonb;
  v_id_order bigint[] := '{}'::bigint[];
  v_book public.books%rowtype;
  v_items jsonb := '[]'::jsonb;
  v_total numeric(12,2) := 0;
  v_total_qty integer := 0;
  v_line_total numeric(12,2);
  v_name text;
  v_phone text;
  v_city text;
  v_address text;
  v_delivery text;
  v_note text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF public.is_member_active() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active member required';
  END IF;

  v_order_no := btrim(coalesce(p_order_no, ''));
  IF v_order_no !~ '^KB-[0-9]{6}-([0-9]{4}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8})$' THEN
    RAISE EXCEPTION 'invalid_order_no';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_items';
  END IF;
  v_n := jsonb_array_length(p_items);
  IF v_n < 1 THEN
    RAISE EXCEPTION 'empty_items';
  END IF;
  IF v_n > 50 THEN
    RAISE EXCEPTION 'too_many_items';
  END IF;

  FOR v_i IN 0 .. v_n - 1 LOOP
    v_elem := p_items -> v_i;
    IF v_elem IS NULL OR jsonb_typeof(v_elem) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_items';
    END IF;

    IF jsonb_typeof(v_elem -> 'book_id') IS DISTINCT FROM 'number'
       AND jsonb_typeof(v_elem -> 'book_id') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_book_id';
    END IF;
    v_id_text := btrim(v_elem ->> 'book_id');
    IF v_id_text IS NULL OR v_id_text !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION 'invalid_book_id';
    END IF;
    BEGIN
      v_book_id := v_id_text::bigint;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid_book_id';
    END;
    IF v_book_id IS NULL OR v_book_id <= 0 THEN
      RAISE EXCEPTION 'invalid_book_id';
    END IF;

    IF jsonb_typeof(v_elem -> 'qty') IS DISTINCT FROM 'number'
       AND jsonb_typeof(v_elem -> 'qty') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF btrim(v_elem ->> 'qty') !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    BEGIN
      v_qty := btrim(v_elem ->> 'qty')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid_quantity';
    END;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 99 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    IF v_qty_map ? v_id_text THEN
      v_merged := (v_qty_map ->> v_id_text)::integer + v_qty;
      IF v_merged > 99 THEN
        RAISE EXCEPTION 'quantity_too_large';
      END IF;
      v_qty_map := jsonb_set(v_qty_map, ARRAY[v_id_text], to_jsonb(v_merged));
    ELSE
      v_qty_map := v_qty_map || jsonb_build_object(v_id_text, v_qty);
      v_id_order := array_append(v_id_order, v_book_id);
    END IF;
  END LOOP;

  FOREACH v_book_id IN ARRAY v_id_order LOOP
    v_id_text := v_book_id::text;
    v_qty := (v_qty_map ->> v_id_text)::integer;

    SELECT * INTO v_book
    FROM public.books
    WHERE public.books.id = v_book_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'book_not_found';
    END IF;
    IF v_book.is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'book_inactive';
    END IF;
    IF v_book.price IS NULL OR v_book.price < 0 THEN
      RAISE EXCEPTION 'invalid_book_price';
    END IF;
    IF v_book.stock IS NULL THEN
      RAISE EXCEPTION 'stock_unconfigured';
    END IF;
    IF v_book.stock < v_qty THEN
      RAISE EXCEPTION 'insufficient_stock'
        USING DETAIL = 'book_id=' || v_book.id::text || ' requested=' || v_qty::text || ' available=' || v_book.stock::text,
              HINT = 'not_enough_stock';
    END IF;

    v_line_total := round(v_book.price * v_qty, 2);
    v_total := v_total + v_line_total;
    v_total_qty := v_total_qty + v_qty;

    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'book_id', v_book.id,
        'title', coalesce(v_book.title, ''),
        'author', coalesce(v_book.author, ''),
        'price', v_book.price,
        'qty', v_qty,
        'line_total', v_line_total
      )
    );
  END LOOP;

  IF jsonb_array_length(v_items) < 1 OR v_total_qty < 1 THEN
    RAISE EXCEPTION 'empty_items';
  END IF;

  v_name := left(btrim(coalesce(p_customer_name, '')), 200);
  v_phone := left(btrim(coalesce(p_customer_phone, '')), 200);
  v_city := left(btrim(coalesce(p_customer_city, '')), 200);
  v_address := left(btrim(coalesce(p_customer_address, '')), 500);
  v_delivery := left(btrim(coalesce(p_delivery_method, '')), 200);
  v_note := left(btrim(coalesce(p_customer_note, '')), 1000);

  RETURN QUERY
  INSERT INTO public.orders (
    order_no,
    user_id,
    status,
    items,
    total,
    total_qty,
    customer_name,
    customer_phone,
    customer_city,
    customer_address,
    delivery_method,
    customer_note
  ) VALUES (
    v_order_no,
    v_uid,
    'prepared',
    v_items,
    v_total,
    v_total_qty,
    v_name,
    v_phone,
    v_city,
    v_address,
    v_delivery,
    v_note
  )
  RETURNING *;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_member_order(text, jsonb, text, text, text, text, text, text),
  public.create_member_volume_order(text, jsonb, text, text, text, text, text, text),
  public.quote_book_volume_cart(jsonb), public.query_public_book_catalog(jsonb),
  public.get_public_book_volume_group_storefront(bigint, text, bigint) TO authenticated;
