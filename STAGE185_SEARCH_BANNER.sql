-- STAGE185: search that forgives spelling, and the «ئەپنى چۈشۈرۈڭ» bar. Needs Stages 152, 162, 169 and 176. Safe to run again.
-- Search: one comparison rule for every book and author search (letter forms, a missing ئ, spaces), and one typo in a word of
-- five letters or more, shown only when nothing matches as typed. No book, price, stock, order or member row is read for
-- writing or changed. The bar: one settings row, off until the admin turns it on.
-- Rollback: STAGE185_SEARCH_BANNER_ROLLBACK.sql
BEGIN;

-- The one comparison form. Arabic letter shapes become plain letters; ي/ى/ې, ە/ه/ھ/ة, ك/ک/ڭ and و/ۇ/ۆ/ۈ count as one letter
-- each; أ/إ/آ count as ا; ئ, vowel marks and invisible characters are dropped; punctuation and repeated spaces become one space.
CREATE OR REPLACE FUNCTION private.kutadgu_search_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT btrim(regexp_replace(
    translate(
      regexp_replace(lower(normalize(coalesce(p_text, ''), NFKC)),
        '[\u00ad\u0610-\u061a\u0621\u0626\u0640\u064b-\u065f\u0670\u06d6-\u06ed\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]', '', 'g'),
      U&'\064A\0649\06CC\06D2\06D0' || U&'\06D5\0647\06BE\06C1\0629\06C0' || U&'\0643\06A9\06AD' || U&'\06C7\06C6\06C8\0624' || U&'\0622\0623\0625\0671'
        || U&'\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9',
      U&'\0649\0649\0649\0649\0649' || U&'\06D5\06D5\06D5\06D5\06D5\06D5' || U&'\0643\0643\0643' || U&'\0648\0648\0648\0648' || U&'\0627\0627\0627\0627'
        || '01234567890123456789'
    ),
    '[[:space:].,\u060c\u061b\u061f\u06d4\u2013\u2014;:!?''"«»()\[\]{}_/\\|·•%*+=<>-]+', ' ', 'g'
  ))
$fn$;

-- True when every word of p_query is inside p_text (words of 1-2 letters must start a word), or when the two are the same
-- apart from where the spaces are. ې counts as ى (the key's rule) and, on a second look, as ە.
CREATE OR REPLACE FUNCTION private.kutadgu_search_match(p_text text, p_query text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  t text;
  q text;
  w text;
  all_found boolean;
BEGIN
  FOR pass IN 1..2 LOOP
    IF pass = 1 THEN
      t := private.kutadgu_search_key(p_text);
      q := private.kutadgu_search_key(p_query);
    ELSE
      EXIT WHEN strpos(concat(p_text, p_query), U&'\06D0') = 0;
      t := private.kutadgu_search_key(translate(p_text, U&'\06D0', U&'\06D5'));
      q := private.kutadgu_search_key(translate(p_query, U&'\06D0', U&'\06D5'));
    END IF;
    IF q = '' THEN RETURN false; END IF;
    all_found := true;
    FOREACH w IN ARRAY string_to_array(q, ' ') LOOP
      IF strpos(CASE WHEN char_length(w) < 3 THEN ' ' || t ELSE t END, CASE WHEN char_length(w) < 3 THEN ' ' || w ELSE w END) = 0 THEN
        all_found := false;
        EXIT;
      END IF;
    END LOOP;
    IF all_found OR (char_length(replace(q, ' ', '')) >= 4 AND strpos(replace(t, ' ', ''), replace(q, ' ', '')) > 0) THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END
$fn$;

-- One letter missing, extra or wrong, or two neighbouring letters swapped.
CREATE OR REPLACE FUNCTION private.kutadgu_one_edit(a text, b text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  la integer := char_length(a);
  lb integer := char_length(b);
  i integer := 1;
BEGIN
  IF a = b THEN RETURN true; END IF;
  IF abs(la - lb) > 1 THEN RETURN false; END IF;
  WHILE i <= least(la, lb) AND substr(a, i, 1) = substr(b, i, 1) LOOP
    i := i + 1;
  END LOOP;
  IF la > lb THEN RETURN substr(a, i + 1) = substr(b, i); END IF;
  IF lb > la THEN RETURN substr(a, i) = substr(b, i + 1); END IF;
  RETURN substr(a, i + 1) = substr(b, i + 1)
    OR (substr(a, i, 1) = substr(b, i + 1, 1) AND substr(a, i + 1, 1) = substr(b, i, 1) AND substr(a, i + 2) = substr(b, i + 2));
END
$fn$;

-- True when all words of p_query but exactly one are in p_text as typed, and that one (five letters or more, no digits) is one
-- edit from a word of p_text. From six letters it may also be one edit from the start of a longer word (a word with endings).
CREATE OR REPLACE FUNCTION private.kutadgu_search_near(p_text text, p_query text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  t text := private.kutadgu_search_key(p_text);
  words text[] := string_to_array(private.kutadgu_search_key(p_query), ' ');
  w text;
  tw text;
  missed text := NULL;
  n integer;
BEGIN
  IF coalesce(cardinality(words), 0) = 0 OR cardinality(words) > 8 THEN RETURN false; END IF;
  FOREACH w IN ARRAY words LOOP
    IF strpos(CASE WHEN char_length(w) < 3 THEN ' ' || t ELSE t END, CASE WHEN char_length(w) < 3 THEN ' ' || w ELSE w END) = 0 THEN
      IF missed IS NOT NULL THEN RETURN false; END IF;
      missed := w;
    END IF;
  END LOOP;
  IF missed IS NULL THEN RETURN false; END IF;
  n := char_length(missed);
  IF n < 5 OR missed ~ '[0-9]' THEN RETURN false; END IF;
  FOREACH tw IN ARRAY string_to_array(t, ' ') LOOP
    CONTINUE WHEN char_length(tw) < n - 1;
    IF private.kutadgu_one_edit(missed, tw) THEN RETURN true; END IF;
    IF n >= 6 AND char_length(tw) > n + 1 AND (
         private.kutadgu_one_edit(missed, left(tw, n - 1))
      OR private.kutadgu_one_edit(missed, left(tw, n))
      OR private.kutadgu_one_edit(missed, left(tw, n + 1))) THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END
$fn$;

REVOKE ALL ON FUNCTION private.kutadgu_search_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.kutadgu_search_match(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.kutadgu_one_edit(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.kutadgu_search_near(text, text) FROM PUBLIC;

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

-- Author search by the same rule.
CREATE OR REPLACE FUNCTION public.reading_authors_search(p_q text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH q AS (SELECT left(btrim(coalesce(p_q, '')), 200) AS s, private.kutadgu_search_key(left(coalesce(p_q, ''), 200)) AS k),
  named AS MATERIALIZED (
    SELECT i.id, i.display_name FROM public.catalog_identities i, q
    WHERE char_length(q.k) >= 2 AND NOT private.reading_author_placeholder(i.display_name)
      AND EXISTS (SELECT 1 FROM public.book_credits c WHERE c.identity_id = i.id AND c.role = 'author')
  ),
  direct AS MATERIALIZED (
    SELECT n.id FROM named n, q
    WHERE position(q.k IN private.kutadgu_search_key(n.display_name)) > 0 OR private.kutadgu_search_match(n.display_name, q.s)
  ),
  near AS (
    SELECT n.id FROM named n, q
    WHERE NOT EXISTS (SELECT 1 FROM direct) AND private.kutadgu_search_near(n.display_name, q.s)
  ),
  hit AS (
    SELECT DISTINCT private.reading_author_root(u.id) AS id FROM (SELECT id FROM direct UNION ALL SELECT id FROM near) u
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.display_name, 'photo', x.photo_path) ORDER BY x.display_name), '[]'::jsonb)
  FROM (SELECT i.id, i.display_name, a.photo_path FROM hit JOIN public.catalog_identities i ON i.id = hit.id
        LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id ORDER BY i.display_name LIMIT 20) x
$function$;

-- Which reading books match the words. Everyone is told only about published public books; an admin about every one.
-- The caller already has its own list and only keeps the named ones.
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
        THEN (SELECT concat_ws(' ', b.title, b.author) FROM public.books b WHERE b.id = e.book_id)
        ELSE concat_ws(' ', e.title, e.author)
      END AS words
    FROM public.reading_editions e, q
    WHERE q.k <> '' AND ((e.status = 'published' AND e.audience = 'public') OR public.is_kutadgu_admin())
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

-- The same for the admin's book lists: every shop book, for a signed-in admin with the second step done.
CREATE OR REPLACE FUNCTION public.search_admin_books(p_q text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_q text := left(btrim(coalesce(p_q, '')), 200);
  v_result jsonb;
BEGIN
  IF NOT coalesce(public.is_kutadgu_admin(), false) OR coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF private.kutadgu_search_key(v_q) = '' THEN
    RETURN jsonb_build_object('near', false, 'ids', '[]'::jsonb);
  END IF;
  WITH pool AS MATERIALIZED (
    SELECT b.id, concat_ws(' ', b.title, b.author, b.translator, b.publisher, b.category, b.isbn) AS words FROM public.books b
  ),
  direct AS MATERIALIZED (
    SELECT p.id FROM pool p WHERE private.kutadgu_search_match(p.words, v_q)
  ),
  near AS MATERIALIZED (
    SELECT p.id FROM pool p WHERE NOT EXISTS (SELECT 1 FROM direct) AND private.kutadgu_search_near(p.words, v_q)
  )
  SELECT jsonb_build_object(
    'near', EXISTS (SELECT 1 FROM near),
    'ids', coalesce((SELECT jsonb_agg(u.id) FROM (SELECT id FROM direct UNION ALL SELECT id FROM near ORDER BY id DESC LIMIT 500) u), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.search_reading_books(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_admin_books(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_reading_books(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_admin_books(text) TO authenticated;

-- The «ئەپنى چۈشۈرۈڭ» bar of the phone website: one row, off by default. Anyone may read it; only an admin (second step done)
-- may change it. The two addresses can only be the stores' own.
CREATE TABLE IF NOT EXISTS public.store_app_banner (
  id integer PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  ios_url text NOT NULL DEFAULT '',
  android_url text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_app_banner_singleton CHECK (id = 1),
  CONSTRAINT store_app_banner_ios CHECK (ios_url = '' OR (char_length(ios_url) <= 300 AND ios_url ~ '^https://apps\.apple\.com/[A-Za-z0-9._~/?=&%-]+$')),
  CONSTRAINT store_app_banner_android CHECK (android_url = '' OR (char_length(android_url) <= 300 AND android_url ~ '^https://play\.google\.com/[A-Za-z0-9._~/?=&%-]+$'))
);
INSERT INTO public.store_app_banner (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.store_app_banner ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_app_banner FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.store_app_banner TO anon, authenticated;
GRANT UPDATE (enabled, ios_url, android_url, updated_at) ON TABLE public.store_app_banner TO authenticated;

DROP POLICY IF EXISTS store_app_banner_select_public ON public.store_app_banner;
CREATE POLICY store_app_banner_select_public ON public.store_app_banner FOR SELECT TO anon, authenticated USING (id = 1);
DROP POLICY IF EXISTS store_app_banner_update_admin ON public.store_app_banner;
CREATE POLICY store_app_banner_update_admin ON public.store_app_banner FOR UPDATE TO authenticated
  USING (public.is_kutadgu_admin() AND id = 1) WITH CHECK (public.is_kutadgu_admin() AND id = 1);
DROP POLICY IF EXISTS "aal2 required to update store_app_banner" ON public.store_app_banner;
CREATE POLICY "aal2 required to update store_app_banner" ON public.store_app_banner AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT auth.jwt() ->> 'aal') = 'aal2') WITH CHECK ((SELECT auth.jwt() ->> 'aal') = 'aal2');

NOTIFY pgrst, 'reload schema';
COMMIT;
