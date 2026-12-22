\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
CREATE SCHEMA test;
GRANT USAGE ON SCHEMA test TO authenticated;

CREATE FUNCTION test.claims(p_aal text DEFAULT 'aal2', p_sub text DEFAULT '22222222-2222-4222-8222-222222222222')
RETURNS text LANGUAGE sql AS $$ SELECT jsonb_build_object('sub', p_sub, 'aal', p_aal, 'role', 'authenticated')::text $$;

CREATE FUNCTION test.cover(p_tag text) RETURNS text LANGUAGE sql AS
$$ SELECT 'https://www.kutadgubilik.com/__r2/book-covers/series-new/abc/part-1-' || p_tag || '.webp' $$;

-- one new volume as the admin screen sends it
CREATE FUNCTION test.volume(n integer, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'label', n || '-قىسىم',
    'fields', jsonb_build_object(
      'title', 'سىناق توپلام ' || p_tag || ' ' || n || '. قىسىم',
      'price', 100 * n, 'stock', 5, 'pages', 200 + n, 'isbn', '978-975-00-0000-' || n,
      'source', 'history.html', 'category', 'تارىخ', 'publish_year', 2024,
      'cover_type', 'hardcover', 'book_size', 'A5', 'interior_print_type', 'bw',
      'description', 'چۈشەندۈرۈش', 'is_new', false, 'is_recommended', true,
      'image_url', test.cover(p_tag || n),
      'cover_sha256', encode(sha256((p_tag || n)::bytea), 'hex'),
      'cover_dhash', '00000000000000aa',
      'gallery_images', jsonb_build_array(test.cover(p_tag || n || '-inner'))),
    'credits', jsonb_build_object('authors', jsonb_build_array('ئاپتور بىر', 'ئاپتور ئىككى'),
      'translators', jsonb_build_array('تەرجىمان'), 'publisher', 'نەشرىيات'));
$$;

CREATE FUNCTION test.payload(p_count integer, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'visible', true,
    'group', jsonb_build_object('title', 'سىناق توپلام ' || p_tag, 'author', 'ئاپتور بىر، ئاپتور ئىككى',
      'category', 'تارىخ', 'source', 'history.html', 'description', 'چۈشەندۈرۈش'),
    'volumes', (SELECT jsonb_agg(test.volume(n, p_tag) ORDER BY n) FROM generate_series(1, p_count) AS n));
$$;

CREATE FUNCTION test.save(p_request integer, p_payload jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.admin_save_book_set(('00000000-0000-4000-8000-' || lpad(p_request::text, 12, '0'))::uuid, p_payload)
$$;

-- expects the save to fail with a message and to leave no trace
CREATE FUNCTION test.fails(p_request integer, p_payload jsonb, p_message text, p_name text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_before text; v_after text; v_error text;
BEGIN
  v_before := test.counts();
  BEGIN
    PERFORM test.save(p_request, p_payload);
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
  END;
  v_after := test.counts();
  IF v_error IS NULL THEN RAISE EXCEPTION 'FAIL % : save succeeded', p_name; END IF;
  IF v_error NOT LIKE p_message || '%' THEN RAISE EXCEPTION 'FAIL % : got %', p_name, v_error; END IF;
  IF v_before <> v_after THEN RAISE EXCEPTION 'FAIL % : left rows % -> %', p_name, v_before, v_after; END IF;
  RETURN 'PASS ' || p_name;
END $$;

CREATE FUNCTION test.counts() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT concat_ws('/', (SELECT count(*) FROM public.books), (SELECT count(*) FROM public.book_volume_groups),
    (SELECT count(*) FROM public.book_volume_group_members), (SELECT count(*) FROM public.book_credits),
    (SELECT count(*) FROM public.book_volume_series_requests), (SELECT count(*) FROM public.book_price_history),
    (SELECT md5(coalesce(string_agg(to_jsonb(b)::text, ',' ORDER BY b.id), '')) FROM public.books b),
    (SELECT md5(coalesce(string_agg(to_jsonb(g)::text, ',' ORDER BY g.id), '')) FROM public.book_volume_groups g))
$$;

CREATE FUNCTION test.ok(p_condition boolean, p_name text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_condition IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_name; END IF;
  RETURN 'PASS ' || p_name;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO authenticated;

INSERT INTO public.book_categories (slug, source, label, sort_order) VALUES ('history', 'history.html', 'تارىخ', 1);
-- an ordinary book that exists before the set
INSERT INTO public.books (title, author, price, stock, image_url, source, category, description, publisher, isbn)
VALUES ('بار كىتاب', 'بار ئاپتور', 55, 3, 'https://www.kutadgubilik.com/__r2/book-covers/old.webp', 'history.html', 'تارىخ', 'كونا', 'كونا نەشرىيات', '9789750000999');
CREATE TABLE test.snapshot AS SELECT * FROM public.books;
GRANT SELECT ON test.snapshot TO authenticated;

-- ---------- access ----------
SELECT test.ok(NOT has_function_privilege('anon', 'public.admin_save_book_set(uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.admin_list_book_sets()', 'EXECUTE'), 'anonymous cannot call the new functions');
SET ROLE authenticated;
SELECT set_config('request.jwt.claims', test.claims('aal1'), false) <> '';
SELECT test.fails(1, test.payload(3, 'a'), 'Admin AAL2 required', 'admin without the second factor is refused');
SELECT set_config('request.jwt.claims', test.claims('aal2', '33333333-3333-4333-8333-333333333333'), false) <> '';
SELECT test.fails(1, test.payload(3, 'a'), 'Admin AAL2 required', 'a signed-in non-admin is refused');
SELECT set_config('request.jwt.claims', test.claims(), false) <> '';

-- ---------- create a set with 3 volumes ----------
SELECT test.save(10, test.payload(3, 'a')) AS s1 \gset
SELECT (:'s1'::jsonb)->>'id' AS gid \gset
-- the set tables have no grants to signed-in users, so the checks below read as owner
RESET ROLE;
SELECT test.ok((:'s1'::jsonb)->>'is_public' = 'true' AND jsonb_array_length((:'s1'::jsonb)->'members') = 3
  AND (:'s1'::jsonb)->>'complete_set_price' IS NULL, 'three volumes are saved as one public set with no set price');
SELECT test.ok((SELECT string_agg(m.position || ':' || m.volume_label || ':' || b.title || ':' || b.price || ':' || b.original_price || ':' || b.stock || ':' || b.pages, ' | ' ORDER BY m.position)
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid)
  = '1:1-قىسىم:سىناق توپلام a 1. قىسىم:100:100:5:201 | 2:2-قىسىم:سىناق توپلام a 2. قىسىم:200:200:5:202 | 3:3-قىسىم:سىناق توپلام a 3. قىسىم:300:300:5:203',
  'titles, labels, prices, stock and pages are per volume and in order');
SELECT test.ok((SELECT bool_and(b.is_active AND b.submission_status = 'approved' AND b.author = 'ئاپتور بىر، ئاپتور ئىككى'
    AND b.translator = 'تەرجىمان' AND b.publisher = 'نەشرىيات' AND b.source = 'history.html' AND b.category = 'تارىخ'
    AND b.description = 'چۈشەندۈرۈش' AND b.book_size = 'A5' AND b.cover_type = 'hardcover' AND b.interior_print_type = 'bw'
    AND NOT b.is_color_print AND b.publish_year = 2024 AND b.is_recommended AND NOT b.is_new
    AND jsonb_array_length(b.gallery_images) = 1 AND b.isbn ~ '^[0-9]{13}$')
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid),
  'shared fields reach every volume');
SELECT test.ok((SELECT count(*) FROM public.book_credits c JOIN public.book_volume_group_members m ON m.book_id = c.book_id
  WHERE m.group_id = :gid) = 12, 'each volume has two authors, a translator and a publisher');
SELECT test.ok((SELECT count(*) FROM public.books b JOIN public.book_volume_group_members m ON m.book_id = b.id
  WHERE m.group_id = :gid AND b.cover_dhash IS NOT NULL) = 1, 'look-alike volume covers do not block the save');
SELECT test.ok((public.quote_book_volume_cart(jsonb_build_array(jsonb_build_object('kind', 'set', 'group_id', :gid, 'qty', 1)))->>'total')::numeric = 600,
  'the cart charges the sum of the volume prices');
SELECT test.ok((SELECT set_price = 600 FROM private.kutadgu_public_volume_groups() WHERE group_id = :gid), 'the storefront shows the set at the sum');
SELECT test.ok((SELECT public_slug <> '' AND slug LIKE 'series-%' FROM public.book_volume_groups WHERE id = :gid), 'the set has a web address');
SELECT test.ok((SELECT e->>'price' = '600' AND e->>'member_count' = '3' AND e->>'image_url' = test.cover('a1') AND jsonb_array_length(e->'book_ids') = 3
  FROM jsonb_array_elements(public.admin_list_book_sets()) e WHERE e->>'id' = :'gid'), 'the set list shows count, cover and total');

-- ---------- a repeated save does not duplicate ----------
SELECT test.counts() AS before_repeat \gset
SELECT test.save(10, test.payload(3, 'a')) AS again \gset
SELECT test.ok((:'again'::jsonb)->>'replayed' = 'true' AND (:'again'::jsonb)->>'id' = :'gid' AND test.counts() = :'before_repeat',
  'saving the same request twice returns the same set and adds nothing');
SELECT test.fails(10, test.payload(3, 'b'), 'idempotency_payload_mismatch', 'a reused request id with other data is refused');

-- ---------- a failed save leaves nothing ----------
SELECT test.fails(20, jsonb_set(test.payload(3, 'f'), '{volumes,2,fields,price}', '"x"'), 'invalid_volume_price', 'a bad price on volume 3 saves nothing');
SELECT test.fails(20, jsonb_set(test.payload(3, 'f'), '{volumes,2,credits,authors}', '["ا","ا"]'), 'duplicate credit name', 'a late author error saves nothing');
SELECT test.fails(20, jsonb_set(test.payload(3, 'f'), '{volumes,2,fields,image_url}', to_jsonb(test.cover('f1'))), 'volume_cover_already_used', 'one cover cannot serve two volumes');
SELECT test.fails(20, jsonb_set(test.payload(3, 'f'), '{volumes,2,fields,pages}', '0'), 'new row for relation', 'a database rule on volume 3 saves nothing');
SELECT test.fails(20, jsonb_set(test.payload(3, 'f'), '{volumes,0,fields,image_url}', '"https://evil.example/x.webp"'), 'invalid_volume_cover', 'a foreign cover address is refused');
SELECT test.fails(20, test.payload(1, 'f'), 'invalid_volume_count', 'one volume is not a set');
SELECT test.fails(20, jsonb_set(test.payload(2, 'f'), '{volumes,0,fields,sales_count}', '999'), 'invalid_set_field', 'fields outside the screen are refused');
SELECT test.ok((test.save(20, test.payload(3, 'f')))->>'replayed' = 'false', 'the same request id works after a failed try');

-- ---------- add a volume to an existing set ----------
SELECT id AS v1 FROM public.books WHERE title = 'سىناق توپلام a 1. قىسىم' \gset
SELECT revision AS rev, public_slug AS web FROM public.book_volume_groups WHERE id = :gid \gset
CREATE TEMP TABLE before_add AS SELECT b.* FROM public.books b JOIN public.book_volume_group_members m ON m.book_id = b.id WHERE m.group_id = :gid;
CREATE TEMP TABLE edit AS
  SELECT jsonb_build_object('group_id', :gid, 'expected_revision', :rev, 'group', '{}'::jsonb,
    'volumes', (SELECT jsonb_agg(jsonb_build_object('book_id', m.book_id, 'label', m.volume_label, 'fields', '{}'::jsonb) ORDER BY m.position)
                FROM public.book_volume_group_members m WHERE m.group_id = :gid)
      || jsonb_build_array(test.volume(4, 'a'))) AS payload;
SELECT test.fails(30, (SELECT jsonb_set(payload, '{expected_revision}', '999') FROM edit), 'stale_volume_group_revision', 'an outdated screen cannot overwrite a set');
SELECT test.save(31, (SELECT payload FROM edit)) AS s2 \gset
SELECT test.ok(jsonb_array_length((:'s2'::jsonb)->'members') = 4 AND (:'s2'::jsonb)->>'is_public' = 'true', 'the new volume joins and the set stays public');
SELECT test.ok(NOT EXISTS (SELECT * FROM before_add EXCEPT SELECT b.* FROM public.books b), 'the old volumes are not touched');
SELECT test.ok((SELECT public_slug = :'web' AND revision > :rev AND title = 'سىناق توپلام a' FROM public.book_volume_groups WHERE id = :gid),
  'the web address and title stay');
SELECT test.ok((SELECT count(*) = 1 FROM public.books WHERE title = 'سىناق توپلام a 4. قىسىم' AND is_active), 'the added volume is visible');
SELECT test.ok((test.save(31, (SELECT payload FROM edit)))->>'replayed' = 'true'
  AND (SELECT count(*) = 4 FROM public.book_volume_group_members WHERE group_id = :gid), 'a repeated edit adds the volume once');

-- ---------- edit a shared field ----------
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :gid \gset
CREATE TEMP TABLE shared AS
  SELECT jsonb_build_object('group_id', :gid, 'expected_revision', :rev,
    'group', jsonb_build_object('description', 'يېڭى چۈشەندۈرۈش'),
    'volumes', (SELECT jsonb_agg(jsonb_build_object('book_id', m.book_id, 'label', m.volume_label,
                  'fields', CASE WHEN m.position = 2 THEN '{}'::jsonb ELSE '{"description":"يېڭى چۈشەندۈرۈش","publish_year":2025}'::jsonb END,
                  'credits', CASE WHEN m.position = 2 THEN '{}'::jsonb ELSE '{"publisher":"باشقا نەشرىيات"}'::jsonb END) ORDER BY m.position)
                FROM public.book_volume_group_members m WHERE m.group_id = :gid)) AS payload;
SELECT (test.save(40, (SELECT payload FROM shared)))->>'id' <> '';
SELECT test.ok((SELECT string_agg(b.publisher || '/' || b.publish_year || '/' || b.description, ' | ' ORDER BY m.position)
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid)
  = 'باشقا نەشرىيات/2025/يېڭى چۈشەندۈرۈش | نەشرىيات/2024/چۈشەندۈرۈش | باشقا نەشرىيات/2025/يېڭى چۈشەندۈرۈش | باشقا نەشرىيات/2025/يېڭى چۈشەندۈرۈش',
  'a shared edit changes only the volumes that follow it');
SELECT test.ok((SELECT sum(b.price) = 1000 AND bool_and(b.author = 'ئاپتور بىر، ئاپتور ئىككى')
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid)
  AND (SELECT count(*) = 0 FROM public.book_price_history) AND (SELECT description = 'يېڭى چۈشەندۈرۈش' FROM public.book_volume_groups WHERE id = :gid),
  'prices and authors are unchanged by a shared edit');

-- one field of one volume: nothing else is written
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :gid \gset
CREATE TEMP TABLE before_one AS SELECT m.position, b.price, b.original_price, b.title, b.stock
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid;
SELECT (test.save(41, jsonb_build_object('group_id', :gid, 'expected_revision', :rev,
  'volumes', (SELECT jsonb_agg(jsonb_build_object('book_id', m.book_id, 'label', m.volume_label,
                'fields', CASE WHEN m.position = 2 THEN '{"price":"250.50"}'::jsonb ELSE '{}'::jsonb END) ORDER BY m.position)
              FROM public.book_volume_group_members m WHERE m.group_id = :gid))))->>'id' <> '';
SELECT test.ok((SELECT bool_and(b.title = o.title AND b.stock = o.stock
    AND b.price = CASE WHEN m.position = 2 THEN 250.50 ELSE o.price END
    AND b.original_price IS NOT DISTINCT FROM o.original_price)
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id
  JOIN before_one o ON o.position = m.position WHERE m.group_id = :gid),
  'changing one price writes that price only, and keeps the first price');

-- ---------- reorder and take a volume out ----------
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :gid \gset
SELECT book_id AS v2 FROM public.book_volume_group_members WHERE group_id = :gid AND position = 2 \gset
SELECT (test.save(50, jsonb_build_object('group_id', :gid, 'expected_revision', :rev,
  'volumes', (SELECT jsonb_agg(jsonb_build_object('book_id', m.book_id, 'label', (row_number) || '-قىسىم') ORDER BY row_number)
    FROM (SELECT book_id, row_number() OVER (ORDER BY position DESC) FROM public.book_volume_group_members WHERE group_id = :gid AND book_id <> :v2) m))))->>'id' <> '';
SELECT test.ok((SELECT count(*) = 3 AND min(position) = 1 AND max(position) = 3 FROM public.book_volume_group_members WHERE group_id = :gid)
  AND (SELECT book_id = :v1 FROM public.book_volume_group_members WHERE group_id = :gid AND position = 3)
  AND (SELECT is_active AND submission_status = 'approved' FROM public.books WHERE id = :v2),
  'volumes reorder, and a removed volume stays as an ordinary book');

-- ---------- hide and show the whole set ----------
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :gid \gset
CREATE TEMP TABLE members AS SELECT jsonb_agg(jsonb_build_object('book_id', book_id, 'label', volume_label) ORDER BY position) AS list
  FROM public.book_volume_group_members WHERE group_id = :gid;
SELECT (test.save(60, jsonb_build_object('group_id', :gid, 'expected_revision', :rev, 'visible', false, 'volumes', (SELECT list FROM members))))->>'id' <> '';
SELECT test.ok((SELECT NOT is_public FROM public.book_volume_groups WHERE id = :gid)
  AND (SELECT bool_and(NOT b.is_active) FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid),
  'switching off hides the set and its volumes');
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :gid \gset
SELECT (test.save(61, jsonb_build_object('group_id', :gid, 'expected_revision', :rev, 'visible', true, 'volumes', (SELECT list FROM members))))->>'id' <> '';
SELECT test.ok((SELECT is_public AND is_active FROM public.book_volume_groups WHERE id = :gid)
  AND (SELECT bool_and(b.is_active) FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :gid),
  'switching on shows them again');

-- ---------- a hidden draft, then publish ----------
SELECT test.save(70, jsonb_set(test.payload(2, 'd'), '{visible}', 'false')) AS d \gset
SELECT (:'d'::jsonb)->>'id' AS did \gset
SELECT test.ok((:'d'::jsonb)->>'is_public' = 'false' AND (SELECT bool_and(NOT b.is_active AND b.submission_status = 'series_draft')
  FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :did), 'with the switch off new volumes stay hidden');
SELECT revision AS rev FROM public.book_volume_groups WHERE id = :did \gset
SELECT (test.save(71, jsonb_build_object('group_id', :did, 'expected_revision', :rev, 'visible', true, 'volumes',
  (SELECT jsonb_agg(jsonb_build_object('book_id', book_id, 'label', volume_label) ORDER BY position) FROM public.book_volume_group_members WHERE group_id = :did))))->>'id' <> '';
SELECT test.ok((SELECT bool_and(b.is_active AND b.submission_status = 'approved') FROM public.book_volume_group_members m
  JOIN public.books b ON b.id = m.book_id WHERE m.group_id = :did) AND (SELECT is_public FROM public.book_volume_groups WHERE id = :did), 'and publish later');

-- ---------- attach a book that already exists ----------
SELECT id AS old FROM public.books WHERE title = 'بار كىتاب' \gset
SELECT test.save(80, jsonb_set(test.payload(2, 'e'), '{volumes,0}', jsonb_build_object('book_id', :old, 'label', '1-قىسىم'))) AS e \gset
SELECT test.ok(NOT EXISTS (SELECT * FROM test.snapshot EXCEPT SELECT * FROM public.books), 'attaching an existing book changes nothing on it');
SELECT test.ok((SELECT b.title = 'سىناق توپلام e 2. قىسىم' FROM public.book_volume_group_members m JOIN public.books b ON b.id = m.book_id
  WHERE m.group_id = ((:'e'::jsonb)->>'id')::bigint AND m.position = 2), 'the new volume beside it is numbered 2');
SELECT test.fails(81, jsonb_set(test.payload(2, 'g'), '{volumes,0}', jsonb_build_object('book_id', :old)), 'volume_already_grouped', 'a book cannot be in two sets');
