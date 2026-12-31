-- STAGE 195: make three read functions much cheaper (Disk IO). Same results as before.
--   1. public.reading_public_editions()      reading list: one pass instead of ~5 lookups per edition
--   2. public.query_public_book_catalog()    shop list and search: descriptions no longer copied through every step
--   3. public.reading_admin_authors()        admin authors list: books counted once
--   4. five indexes on public.books that are exact copies of another index
-- No table or data changes. Undo with STAGE195_DB_IO_ROLLBACK.sql.
-- Grants are kept: CREATE OR REPLACE does not change who may call a function.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if a function is not the one this file was written against, so a newer change is never overwritten.
DO $guard$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_public_editions()', 'd5c0ed61eec51246e7f84cac210c8cc2', 'f222fee87ae0a8fad23f9f9b712b1bca'),
      ('public.query_public_book_catalog(jsonb)', '056c81699a30b1510e714fe773ed7286', 'b6b9ffecfc9c6cb37d6f1227aa2585c1'),
      ('public.reading_admin_authors()', '602557b79f93ad0cd117ef6d9bd452c3', '8f15eee197cc05717cfb1009868386ff')
  ) AS t(fn, expected, already)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.fn::regprocedure) NOT IN (r.expected, r.already) THEN
      RAISE EXCEPTION 'STAGE195: % changed since this file was written; stop and compare first', r.fn;
    END IF;
  END LOOP;
END
$guard$;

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
      'title', CASE WHEN e.kind = 'book' THEN btrim(b.title) ELSE btrim(e.title) END,
      'author', btrim(coalesce(CASE WHEN e.kind = 'book' THEN b.author ELSE e.author END, '')),
      'cover', coalesce(
        CASE WHEN v.prep_params->>'useOwnCover' = 'true' AND v.cover_key IS NOT NULL
             THEN '/api/reading/asset/' || e.edition_key || '/' || v.version || '/cover/cover.webp' END,
        CASE WHEN e.kind = 'book' THEN nullif(btrim(coalesce(b.image_url, '')), '') ELSE e.cover_url END,
        CASE WHEN v.cover_key IS NOT NULL
             THEN '/api/reading/asset/' || e.edition_key || '/' || v.version || '/cover/cover.webp' END,
        (SELECT '/api/reading/asset/' || e.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
           FROM public.reading_pages pg WHERE pg.version_id = v.id AND pg.ord = 1)),
      'bookId', b.id, 'pageCount', v.page_count, 'publishedAt', e.published_at, 'firstPublishedAt', e.first_published_at,
      'locked', e.locked, 'lockedNote', e.locked_note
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
  v_near boolean := false;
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

  WITH
  -- Stage 195: only what filtering and sorting need. Descriptions are read at the end, for the books on the page.
  -- The unit rules are the same as private.kutadgu_public_catalog_units(); change them in both places.
  valid_groups AS MATERIALIZED (
    SELECT
      vg.group_id, vg.slug, vg.title, vg.author, vg.category, vg.source,
      vg.lowest_price, vg.complete_set_price, vg.set_price, vg.representative_image_url,
      vg.representative_book_id, vg.member_count, vg.member_book_ids,
      vg.is_new, vg.is_featured, vg.is_recommended, vg.is_bestseller, vg.sales_count,
      vg.created_at, vg.updated_at
    FROM private.kutadgu_public_volume_groups() AS vg
  ),
  hay AS MATERIALIZED (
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
      b.sales_count::bigint AS sales_count,
      b.created_at,
      b.updated_at,
      CASE WHEN v_search IS NULL THEN NULL
        ELSE concat_ws(' ', b.title, b.author, b.category, b.source, b.isbn) END AS hay_text,
      CASE WHEN v_search IS NULL THEN NULL
        ELSE concat_ws(' ', b.translator, b.publisher) END AS credit_text
    FROM public.books AS b
    WHERE b.is_active
      AND b.submission_status = 'approved'
      AND b.price IS NOT NULL
      AND b.price >= 0
      AND b.id NOT IN (SELECT unnest(vg.member_book_ids) FROM valid_groups AS vg)

    UNION ALL

    SELECT
      'group:' || vg.group_id::text,
      'group'::text,
      NULL::bigint,
      vg.group_id,
      vg.slug,
      vg.title,
      vg.author,
      vg.category,
      vg.source,
      vg.lowest_price,
      vg.complete_set_price,
      vg.set_price,
      vg.representative_image_url,
      NULL::integer,
      NULL::text,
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
      CASE WHEN v_search IS NULL THEN NULL ELSE concat_ws(
        ' ', vg.title, vg.author, vg.category, vg.source,
        (
          SELECT string_agg(
            concat_ws(' ', b.title, b.author, b.category, b.isbn),
            ' ' ORDER BY m.position
          )
          FROM public.book_volume_group_members AS m
          JOIN public.books AS b ON b.id = m.book_id
          WHERE m.group_id = vg.group_id
        )
      ) END,
      CASE WHEN v_search IS NULL THEN NULL ELSE (
        SELECT string_agg(concat_ws(' ', b.translator, b.publisher), ' ' ORDER BY m.position)
        FROM public.book_volume_group_members AS m
        JOIN public.books AS b ON b.id = m.book_id
        WHERE m.group_id = vg.group_id
      ) END
    FROM valid_groups AS vg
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
  -- one typo is forgiven only when nothing at all matches the words as typed
  found AS (
    SELECT coalesce(bool_or(variant_hit OR isbn_hit), false) AS any_hit FROM scored
  ),
  judged AS MATERIALIZED (
    SELECT s.*,
      CASE WHEN v_search IS NOT NULL AND v_isbn_digits IS NULL AND NOT (SELECT any_hit FROM found)
        THEN private.kutadgu_search_near(concat_ws(' ', s.hay_text, s.credit_text), v_search)
        ELSE false
      END AS near_hit
    FROM scored AS s
  ),
  filtered AS MATERIALIZED (
    SELECT u.*
    FROM judged AS u
    WHERE (v_search IS NULL OR u.exact_hit OR u.variant_hit OR u.isbn_hit OR u.near_hit)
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
        -- true when the title or the author is what matched
        'name_hit', v_search IS NOT NULL AND private.kutadgu_search_match(concat_ws(' ', p.title, p.author), v_search),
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
        'description', CASE WHEN p.kind = 'book'
          THEN (SELECT d.description FROM public.books AS d WHERE d.id = p.book_id)
          ELSE (SELECT g.description FROM public.book_volume_groups AS g WHERE g.id = p.group_id)
        END,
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
    ), '[]'::jsonb),
    (SELECT coalesce(bool_or(near_hit), false) FROM filtered)
  INTO v_total, v_items, v_near
  FROM page AS p;

  RETURN jsonb_build_object(
    'total', v_total,
    'near', v_near,
    'offset', v_offset,
    'limit', v_limit,
    'has_more', v_offset + jsonb_array_length(v_items) < v_total,
    'items', v_items
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_authors()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM public._reading_require_admin();
  -- Stage 195: books are counted once for all authors (an author's own credits and those of names merged into it),
  -- not looked up again for every author.
  RETURN coalesce((
    WITH author_books AS (
      SELECT coalesce(m.into_id, c.identity_id) AS root, count(DISTINCT c.book_id) AS books
      FROM public.book_credits c
      LEFT JOIN public.reading_author_merges m ON m.identity_id = c.identity_id
      WHERE c.role = 'author'
      GROUP BY 1
    ),
    merged AS (
      SELECT m.into_id, jsonb_agg(jsonb_build_object('id', j.id, 'name', j.display_name) ORDER BY j.display_name) AS names
      FROM public.reading_author_merges m
      JOIN public.catalog_identities j ON j.id = m.identity_id
      GROUP BY m.into_id
    )
    SELECT jsonb_agg(jsonb_build_object('id', i.id, 'name', i.display_name, 'bio', coalesce(a.bio, ''), 'photo', a.photo_path,
             'books', b.books, 'merged', coalesce(g.names, '[]'::jsonb)) ORDER BY i.display_name)
    FROM author_books b
    JOIN public.catalog_identities i ON i.id = b.root
    LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id
    LEFT JOIN merged g ON g.into_id = i.id
    WHERE NOT EXISTS (SELECT 1 FROM public.reading_author_merges m WHERE m.identity_id = i.id)
      AND NOT private.reading_author_placeholder(i.display_name)
  ), '[]'::jsonb);
END
$function$;

DROP INDEX IF EXISTS public.books_new_manual_active_idx;  -- same as books_new_selected_active_idx
DROP INDEX IF EXISTS public.books_recommended_true_active_idx;  -- same as books_recommended_selected_active_idx
DROP INDEX IF EXISTS public.books_sales_count_active_idx;  -- same as books_active_sales_count_idx
DROP INDEX IF EXISTS public.books_active_new_manual_idx;  -- same as books_new_override_created_idx
DROP INDEX IF EXISTS public.books_recommended_idx;  -- same as books_active_recommended_manual_idx

COMMIT;
