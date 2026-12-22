\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
-- Assertions for STAGE160 on a throwaway database. See stage160-isolated-run.sh.
CREATE SCHEMA test;
GRANT USAGE ON SCHEMA test TO authenticated, anon;

CREATE FUNCTION test.claims(p_sub text DEFAULT '22222222-2222-4222-8222-222222222222')
RETURNS text LANGUAGE sql AS $$ SELECT jsonb_build_object('sub', p_sub, 'aal', 'aal2', 'role', 'authenticated')::text $$;
CREATE FUNCTION test.member() RETURNS text LANGUAGE sql AS
$$ SELECT test.claims('44444444-4444-4444-8444-444444444444') $$;
INSERT INTO auth.users VALUES ('44444444-4444-4444-8444-444444444444');

CREATE FUNCTION test.ok(p_condition boolean, p_name text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_condition IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_name; END IF;
  RETURN 'PASS ' || p_name;
END $$;

-- the statement must fail with this message and leave no order behind
CREATE FUNCTION test.refused(p_sql text, p_message text, p_name text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_error text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
  END;
  IF v_error IS DISTINCT FROM p_message THEN RAISE EXCEPTION 'FAIL % : got %', p_name, coalesce(v_error, 'success'); END IF;
  RETURN 'PASS ' || p_name;
END $$;

CREATE FUNCTION test.volume(n integer, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'label', n || '-قىسىم',
    'fields', jsonb_build_object(
      'title', 'سىناق توپلام ' || p_tag || ' ' || n || '. قىسىم',
      'price', 100 * n, 'stock', 5, 'source', 'history.html', 'category', 'تارىخ',
      'image_url', 'https://www.kutadgubilik.com/__r2/book-covers/series-new/abc/part-' || p_tag || n || '.webp'),
    'credits', jsonb_build_object('authors', jsonb_build_array('ئاپتور بىر')));
$$;
CREATE FUNCTION test.payload(p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'visible', true,
    'group', jsonb_build_object('title', 'سىناق توپلام ' || p_tag, 'author', 'ئاپتور بىر',
      'category', 'تارىخ', 'source', 'history.html', 'description', 'چۈشەندۈرۈش'),
    'volumes', (SELECT jsonb_agg(test.volume(n, p_tag) ORDER BY n) FROM generate_series(1, 3) AS n));
$$;
-- an edit that keeps every volume as it is and optionally names the switch
CREATE FUNCTION test.edit(p_request uuid, p_group bigint, p_flag boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.admin_save_book_set(p_request, jsonb_strip_nulls(jsonb_build_object(
    'group_id', p_group,
    'expected_revision', (public.admin_get_book_volume_group(p_group)->>'revision')::bigint,
    'sold_as_set_only', p_flag,
    'volumes', (SELECT jsonb_agg(jsonb_build_object('book_id', m->'book_id', 'label', m->>'volume_label') ORDER BY (m->>'position')::int)
                FROM jsonb_array_elements(public.admin_get_book_volume_group(p_group)->'members') AS m))));
$$;
CREATE FUNCTION test.quote(p_items jsonb) RETURNS jsonb LANGUAGE sql AS
$$ SELECT public.quote_book_volume_cart(p_items) $$;
CREATE FUNCTION test.one(p_book bigint) RETURNS jsonb LANGUAGE sql AS
$$ SELECT jsonb_build_array(jsonb_build_object('kind', 'book', 'book_id', p_book, 'qty', 1)) $$;
CREATE FUNCTION test.set_line(p_group bigint) RETURNS jsonb LANGUAGE sql AS
$$ SELECT jsonb_build_array(jsonb_build_object('kind', 'set', 'group_id', p_group, 'qty', 1)) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO authenticated, anon;

INSERT INTO public.book_categories (slug, source, label, sort_order) VALUES ('history', 'history.html', 'تارىخ', 1);
INSERT INTO public.books (title, author, price, stock, image_url, source, category, legacy_id)
VALUES ('يالغۇز كىتاب', 'ئاپتور', 55, 3, 'https://www.kutadgubilik.com/__r2/book-covers/old.webp', 'history.html', 'تارىخ', 'old-1');
SELECT id AS lone FROM public.books WHERE legacy_id = 'old-1' \gset

SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.claims(), false) <> '';
SELECT (public.admin_save_book_set('00000000-0000-4000-8000-000000000001', test.payload('a')))->>'id' AS gid \gset
RESET ROLE;
SELECT book_id AS v1 FROM public.book_volume_group_members WHERE group_id = :gid AND position = 1 \gset
SELECT book_id AS v2 FROM public.book_volume_group_members WHERE group_id = :gid AND position = 2 \gset
SELECT book_id AS v3 FROM public.book_volume_group_members WHERE group_id = :gid AND position = 3 \gset
UPDATE public.books SET legacy_id = 'old-volume-2' WHERE id = :v2;

-- ---------- switch off: nothing changes ----------
SELECT test.ok((SELECT NOT sold_as_set_only FROM public.book_volume_groups WHERE id = :gid), 'a new set has the switch off');
SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.claims(), false) <> '';
SELECT test.ok(public.admin_get_book_volume_group(:gid)->>'sold_as_set_only' = 'false', 'the edit screen reads the switch');
SELECT test.ok(public.list_public_set_only_volumes() = '[]'::jsonb, 'no volume is restricted');
SELECT set_config('request.jwt.claims', test.member(), false) <> '';
SELECT test.ok((test.quote(test.one(:v1))->>'total')::numeric = 100, 'a single volume can be priced');
INSERT INTO public.member_cart_items (user_id, book_id, quantity) VALUES (auth.uid(), :'v1', 1);
SELECT test.ok((SELECT count(*) FROM public.member_cart_items) = 1, 'a single volume can be added to the cart');
SELECT test.ok((SELECT count(*) FROM public.create_member_order('KB-261222-0001',
  jsonb_build_array(jsonb_build_object('book_id', :v1, 'qty', 1)))) = 1, 'a single volume can be ordered');
RESET ROLE;

CREATE TABLE test.before AS
SELECT (SELECT md5(string_agg(to_jsonb(b)::text, ',' ORDER BY b.id)) FROM public.books b) AS books,
       (SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) FROM public.orders o) AS orders;

-- ---------- switch on ----------
SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.claims(), false) <> '';
SELECT test.ok(test.edit('00000000-0000-4000-8000-000000000002', :gid, true)->>'sold_as_set_only' = 'true', 'the owner turns the switch on');
SELECT test.ok(test.edit('00000000-0000-4000-8000-000000000003', :gid)->>'sold_as_set_only' = 'true', 'an edit that does not name the switch keeps it');
RESET ROLE;
SELECT test.ok((SELECT books FROM test.before)
  = (SELECT md5(string_agg(to_jsonb(b)::text, ',' ORDER BY b.id)) FROM public.books b), 'turning the switch on changes no book');
SELECT test.ok((SELECT orders FROM test.before) = (SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) FROM public.orders o), 'existing orders are unchanged');

SET ROLE anon;
SELECT test.ok((SELECT jsonb_agg(e->'book_id' ORDER BY (e->>'book_id')::bigint) FROM jsonb_array_elements(public.list_public_set_only_volumes()) e)
  = jsonb_build_array(:v1, :v2, :v3), 'anyone can read which volumes are restricted');
SELECT test.ok((SELECT bool_and(e->>'public_slug' <> '' AND (e->>'group_id')::bigint = :gid) FROM jsonb_array_elements(public.list_public_set_only_volumes()) e),
  'the public read gives the set address');
SELECT test.ok(public.get_public_book_volume_group_storefront(:gid, NULL, NULL)->>'sold_as_set_only' = 'true', 'the set page read has the flag');
SELECT test.ok(public.resolve_public_book_volume_context(:v2)->'group'->>'sold_as_set_only' = 'true', 'the volume page read has the flag');
SELECT test.ok((SELECT bool_and(e->>'sold_as_set_only' = CASE WHEN e->>'kind' = 'group' THEN 'true' ELSE 'false' END) AND count(*) = 2
  FROM jsonb_array_elements(public.query_public_book_catalog('{}'::jsonb)->'items') e), 'catalog search has the flag');
SELECT test.ok((SELECT bool_and(e->>'sold_as_set_only' = CASE WHEN e->>'kind' = 'group' THEN 'true' ELSE 'false' END) AND count(*) = 2
  FROM jsonb_array_elements(public.list_public_book_volume_catalog()->'items') e), 'set catalog list has the flag');
RESET ROLE;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.member(), false) <> '';
SELECT test.refused(format('SELECT test.quote(test.one(%s))', :v1), 'volume_sold_as_set_only', 'a single volume cannot be priced');
SELECT test.refused(format('SELECT test.quote(test.set_line(%s) || test.one(%s))', :gid, :v2), 'volume_sold_as_set_only', 'nor next to the whole set');
SELECT test.ok((test.quote(test.set_line(:gid))->>'total')::numeric = 600, 'the whole set is still priced at the sum');
SELECT test.ok((test.quote(test.one(:lone))->>'total')::numeric = 55, 'an ordinary book is still priced');
SELECT test.refused(format($q$SELECT public.create_member_order('KB-261222-0002', '[{"book_id":%s,"qty":1}]')$q$, :v2),
  'volume_sold_as_set_only', 'a single volume cannot be ordered');
SELECT test.refused(format($q$SELECT public.create_member_order('KB-261222-0003', '[{"book_id":%s,"qty":1},{"book_id":%s,"qty":1}]')$q$, :lone, :v3),
  'volume_sold_as_set_only', 'nor together with another book');
SELECT test.refused(format($q$SELECT public.create_member_volume_order('KB-261222-0004', jsonb_build_object(
    'schema_version', 1, 'expires_at', clock_timestamp() + interval '4 minutes', 'fingerprint', 'x', 'items', test.one(%s)))$q$, :v1),
  'volume_sold_as_set_only', 'nor through a made-up quote');
SELECT test.ok((SELECT count(*) FROM public.create_member_volume_order('KB-261222-0005', test.quote(test.set_line(:gid)))) = 1,
  'the whole set can be ordered');

-- the line saved before the switch stays and can be changed or removed
UPDATE public.member_cart_items SET quantity = 2 WHERE book_id = :'v1';
SELECT test.ok((SELECT quantity FROM public.member_cart_items WHERE book_id = :'v1') = 2, 'an old cart line is kept');
INSERT INTO public.member_cart_items (user_id, book_id) VALUES (auth.uid(), :'v2');
INSERT INTO public.member_cart_items (user_id, book_id) VALUES (auth.uid(), :'v3')
  ON CONFLICT (user_id, book_id) DO NOTHING;
INSERT INTO public.member_cart_items (user_id, book_id) VALUES (auth.uid(), 'old-volume-2');
SELECT test.ok((SELECT string_agg(book_id, ',') FROM public.member_cart_items) = :'v1', 'new single volumes are not saved');
INSERT INTO public.member_cart_items (user_id, book_id) VALUES (auth.uid(), :'v2'), (auth.uid(), :'lone');
SELECT test.ok((SELECT count(*) FROM public.member_cart_items) = 2
  AND EXISTS (SELECT 1 FROM public.member_cart_items WHERE book_id = :'lone'), 'other books in the same insert are saved');
UPDATE public.member_cart_items SET book_id = :'v3' WHERE book_id = :'lone';
SELECT test.ok(EXISTS (SELECT 1 FROM public.member_cart_items WHERE book_id = :'lone'), 'a line cannot be moved onto a volume');
DELETE FROM public.member_cart_items WHERE book_id = :'v1';
SELECT test.ok((SELECT count(*) FROM public.member_cart_items) = 1, 'the member can remove the old line');
RESET ROLE;

-- ---------- a hidden set, and switching off ----------
UPDATE public.book_volume_groups SET is_public = false WHERE id = :gid;
SELECT test.ok(public.list_public_set_only_volumes() = '[]'::jsonb, 'a set that is not on the site restricts nothing');
UPDATE public.book_volume_groups SET is_public = true WHERE id = :gid;
UPDATE public.books SET is_active = false WHERE id = :v3;
SELECT test.ok((SELECT count(*) = 3 AND bool_and(e->>'public_slug' IS NULL) FROM jsonb_array_elements(public.list_public_set_only_volumes()) e),
  'with one volume hidden the others stay restricted and get no link');
UPDATE public.books SET is_active = true WHERE id = :v3;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.claims(), false) <> '';
SELECT test.ok(test.edit('00000000-0000-4000-8000-000000000004', :gid, false)->>'sold_as_set_only' = 'false', 'the owner turns the switch off');
SELECT set_config('request.jwt.claims', test.member(), false) <> '';
SELECT test.ok((test.quote(test.one(:v2))->>'total')::numeric = 200, 'volumes sell separately again');
INSERT INTO public.member_cart_items (user_id, book_id) VALUES (auth.uid(), :'v2');
SELECT test.ok(EXISTS (SELECT 1 FROM public.member_cart_items WHERE book_id = :'v2'), 'and can be added to the cart again');
RESET ROLE;
