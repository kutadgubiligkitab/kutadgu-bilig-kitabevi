-- Stage 158 — one screen for multi-volume books in the admin.
-- MANUAL / REVIEWED APPLY ONLY. Do not run from the application or CI.
--
-- Additive: two new functions. No table, column, policy or row changes, and no
-- existing function is replaced.
--   admin_save_book_set(request_id, payload)  creates or edits a set and its
--     volumes in one transaction. A repeated request id returns the same set.
--   admin_list_book_sets()                    the set list with cover, volume
--     book ids and the sum of the volume prices.
--
-- Only the fields present in the payload are written to an existing book, so an
-- edit never overwrites data the owner did not change. New volumes are ordinary
-- books. complete_set_price is never set here: a new set stays at the sum of its
-- volume prices, and an existing set keeps whatever it already has.
--
-- Rollback: STAGE158_ADMIN_BOOK_SET_ROLLBACK.sql (drops the two functions).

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

  UPDATE public.book_volume_series_requests SET group_id = v_group_id WHERE request_id = p_request_id;

  RETURN public.admin_get_book_volume_group(v_group_id)
    || jsonb_build_object('replayed', false, 'created_book_ids', to_jsonb(v_new_ids));
END;
$save_set$;

CREATE OR REPLACE FUNCTION public.admin_list_book_sets()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list_sets$
BEGIN
  IF coalesce(public.is_kutadgu_admin(), false) IS NOT TRUE
     OR (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Admin AAL2 required' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', g.id,
      'title', g.title,
      'author', g.author,
      'is_public', g.is_public,
      'member_count', s.member_count,
      'book_ids', s.book_ids,
      'price', coalesce(g.complete_set_price, s.total),
      'image_url', r.image_url
    ) ORDER BY g.updated_at DESC, g.id DESC)
    FROM public.book_volume_groups AS g
    CROSS JOIN LATERAL (
      SELECT count(*) AS member_count, sum(b.price) AS total,
             jsonb_agg(m.book_id ORDER BY m.position) AS book_ids
      FROM public.book_volume_group_members AS m
      JOIN public.books AS b ON b.id = m.book_id
      WHERE m.group_id = g.id
    ) AS s
    LEFT JOIN public.books AS r ON r.id = g.representative_book_id
  ), '[]'::jsonb);
END;
$list_sets$;

REVOKE ALL ON FUNCTION public.admin_save_book_set(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_list_book_sets() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_book_set(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_book_sets() TO authenticated;
