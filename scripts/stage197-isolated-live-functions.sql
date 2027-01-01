-- For the Stage 197 tests, on a throwaway database only: these functions exactly as they read on the live project.
CREATE OR REPLACE FUNCTION private.reading_actor(p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
    select coalesce((select m.display_name from public.reading_member_profiles m where m.user_id = p_user), 'بىر ئوقۇرمەن')
  $function$
;

CREATE OR REPLACE FUNCTION private.reading_member()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v uuid := auth.uid();
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'Authentication required' USING errcode = '42501'; END IF;
  RETURN v;
END
$function$;

CREATE OR REPLACE FUNCTION private.reading_may_post(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF private.reading_is_banned(p_user) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = p_user AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL
      AND (NOT private.reading_feature('rules', p_user) OR coalesce(m.rules_version, 0) >= (SELECT r.required_version FROM public.reading_forum_rules r))) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_edition_key text DEFAULT NULL::text, p_image_path text DEFAULT NULL::text, p_question boolean DEFAULT false, p_source text DEFAULT NULL::text, p_book_id bigint DEFAULT NULL::bigint, p_rec_title text DEFAULT NULL::text, p_rec_author text DEFAULT NULL::text, p_font text DEFAULT NULL::text, p_card_color text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_body text; v_source text := btrim(regexp_replace(coalesce(p_source, ''), '\s+', ' ', 'g')); v_id uuid; f record;
  v_types boolean; v_topic text := nullif(p_topic, ''); v_book bigint;
  v_font text := nullif(p_font, ''); v_color text := nullif(p_card_color, '');
  v_rec_title text := btrim(regexp_replace(coalesce(p_rec_title, ''), '\s+', ' ', 'g'));
  v_rec_author text := btrim(regexp_replace(coalesce(p_rec_author, ''), '\s+', ' ', 'g'));
BEGIN
  PERFORM pg_advisory_xact_lock(88172, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  v_types := private.reading_feature('types', v_uid);
  IF v_types THEN
    -- choosing a type is optional: nothing chosen is «ئىختىيارىي يازما»
    v_topic := private.reading_topic_for(coalesce(v_topic, 'free'), true);
    IF v_topic NOT IN ('poem', 'article', 'review', 'opinion', 'creative', 'recommend', 'verse', 'sayings', 'free') THEN
      RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
    END IF;
  ELSIF v_topic IS NULL OR v_topic NOT IN ('books', 'history', 'language', 'other', 'verse', 'sayings') THEN
    RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
  END IF;
  IF v_title <> '' THEN v_title := private.reading_clean_text(v_title, 100); END IF;
  v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));
  IF v_topic <> 'verse' THEN v_source := ''; END IF;
  IF v_source <> '' THEN v_source := private.reading_clean_text(v_source, 200); END IF;
  IF p_edition_key IS NOT NULL AND NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF v_topic = 'recommend' THEN
    -- exactly one book: from the library, from the shop, or a photo of one we do not have, with its name and author
    IF (p_edition_key IS NOT NULL)::integer + (p_book_id IS NOT NULL)::integer + (p_image_path IS NOT NULL)::integer <> 1 THEN
      RAISE EXCEPTION 'One book is needed' USING errcode = '22023';
    END IF;
    IF p_book_id IS NOT NULL THEN
      SELECT b.id INTO v_book FROM public.books b
       WHERE b.id = p_book_id AND b.submission_status = 'approved' AND b.is_active AND nullif(btrim(b.title), '') IS NOT NULL;
      IF v_book IS NULL THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
    END IF;
    IF p_image_path IS NOT NULL THEN
      v_rec_title := private.reading_clean_text(v_rec_title, 200);
      v_rec_author := private.reading_clean_text(v_rec_author, 200);
    ELSE
      v_rec_title := ''; v_rec_author := '';
    END IF;
  ELSE
    v_rec_title := ''; v_rec_author := '';
  END IF;
  -- only a checked picture of this member, not yet on another post
  IF p_image_path IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM public.reading_post_images i WHERE i.path = p_image_path AND i.user_id = v_uid AND i.approved
                   AND i.created_at > clock_timestamp() - interval '24 hours')
       OR EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.image_path = p_image_path)
       OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-post-images' AND o.name = p_image_path)) THEN
    RAISE EXCEPTION 'Picture not found' USING errcode = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '30 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  -- empty means «use the default»; while the choice is switched off for the writer nothing is kept
  IF NOT private.reading_feature('style', v_uid) THEN v_font := NULL; v_color := NULL; END IF;
  IF v_font NOT IN ('normal', 'book', 'calligraphy') OR v_color NOT IN ('white', 'green', 'gold', 'blue', 'rose') THEN RAISE EXCEPTION 'Invalid style' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key, image_path, is_question, source, rec_book_id, rec_title, rec_author, font, card_color)
  VALUES (v_uid, v_topic, v_title, v_body, p_edition_key, p_image_path, coalesce(p_question, false), v_source, v_book, v_rec_title, v_rec_author, v_font, v_color)
  RETURNING id INTO v_id;
  FOR f IN SELECT follower_id FROM public.reading_follows WHERE followed_id = v_uid LOOP
    PERFORM private.reading_notify(f.follower_id, v_uid, 'follow_post', 'ئەگەشكەن كىشىڭىز يازدى',
      private.reading_actor(v_uid) || ': ' || left(regexp_replace(left(coalesce(nullif(v_title, ''), v_body), 400), '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'post', 'postId', v_id), 'follow-post:' || v_id || ':' || f.follower_id);
  END LOOP;
  RETURN jsonb_build_object('id', v_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_reply_add(p_post_id uuid, p_body text, p_reply_to uuid DEFAULT NULL::uuid, p_quote text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; t public.reading_post_replies; v_body text; v_id uuid; v_short text; v_data jsonb;
  v_quote text := nullif(btrim(coalesce(p_quote, ''), E'\n'), '');
BEGIN
  PERFORM pg_advisory_xact_lock(88173, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible';
  IF NOT FOUND OR private.reading_blocked(v_uid, p.user_id) THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p_reply_to IS NOT NULL THEN
    SELECT * INTO t FROM public.reading_post_replies x WHERE x.id = p_reply_to AND x.post_id = p.id AND x.status = 'visible';
    IF NOT FOUND OR private.reading_blocked(v_uid, t.user_id) THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  END IF;
  -- a quote is words that really stand in the comment being answered
  IF v_quote IS NOT NULL AND (t.id IS NULL OR NOT private.reading_feature('quotes', v_uid) OR char_length(v_quote) > 500
       OR btrim(v_quote, E' \t\n') = '' OR position(v_quote IN t.body) = 0) THEN
    RAISE EXCEPTION 'Quote not found' USING errcode = '22023';
  END IF;
  v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));
  IF EXISTS (SELECT 1 FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '10 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 200 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_post_replies (post_id, user_id, reply_to_id, body, quote_text) VALUES (p.id, v_uid, p_reply_to, v_body, v_quote) RETURNING id INTO v_id;
  v_short := private.reading_actor(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80);
  v_data := jsonb_build_object('type', 'post', 'postId', p.id, 'replyId', v_id);
  IF t.id IS NOT NULL THEN
    PERFORM private.reading_notify(t.user_id, v_uid, 'post_reply', 'ئىنكاسىڭىزغا جاۋاب كەلدى', v_short, v_data, 'post-reply:' || v_id || ':' || t.user_id);
  END IF;
  -- the writer of the post is told too, once
  IF t.id IS NULL OR t.user_id <> p.user_id THEN
    PERFORM private.reading_notify(p.user_id, v_uid, 'post_reply', 'يازمىڭىزغا جاۋاب كەلدى', v_short, v_data, 'post-reply:' || v_id || ':' || p.user_id);
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_comment_add(p_edition_key text, p_body text, p_parent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); v_body text := btrim(coalesce(p_body, '')); v_target public.reading_comments; v_parent uuid; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(88168, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  IF NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN RAISE EXCEPTION 'Comment is empty or too long' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v_body) THEN RAISE EXCEPTION 'Comment has a blocked word' USING errcode = 'P0603'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '15 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  IF p_parent_id IS NOT NULL THEN
    SELECT * INTO v_target FROM public.reading_comments c WHERE c.id = p_parent_id AND c.edition_key = p_edition_key AND c.status = 'visible';
    IF NOT FOUND OR private.reading_blocked(v_uid, v_target.user_id) THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
    -- replies are one level deep: a reply to a reply sits under the same comment
    v_parent := coalesce(v_target.parent_id, v_target.id);
  END IF;
  INSERT INTO public.reading_comments (edition_key, user_id, parent_id, body) VALUES (p_edition_key, v_uid, v_parent, v_body) RETURNING id INTO v_id;
  IF v_target.id IS NOT NULL THEN
    PERFORM private.reading_notify(v_target.user_id, v_uid, 'reply', 'ئىنكاسىڭىزغا جاۋاب كەلدى',
      private.reading_actor(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'reply', 'editionId', p_edition_key, 'commentId', v_id), 'reply:' || v_id);
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.catalog_identity_key(p_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when cleaned = '' then null
    when cleaned in ('—', '–', '-', 'ئاپتور ئىسمى') then null
    when lower(cleaned) in ('undefined', 'null', 'unknown') then null
    else cleaned
  end
  from (
    select btrim(normalize(coalesce(p_name, ''), NFC)) as cleaned
  ) keyed;
$function$;

CREATE OR REPLACE FUNCTION public.catalog_credit_legacy_ambiguous(p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select public.catalog_identity_key(p_name) is not null
    and (
      coalesce(p_name, '') ~ '[،,;؛/|&+·•]'
      or coalesce(p_name, '') ~ E'[\n\r]'
      or coalesce(p_name, '') ~ '(^|[[:space:]])ۋە([[:space:]]|$)'
    );
$function$;

CREATE OR REPLACE FUNCTION public.catalog_credit_legacy_join(p_names text[])
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select nullif(array_to_string(array(
    select public.catalog_identity_key(item.name)
    from unnest(coalesce(p_names, array[]::text[])) with ordinality as item(name, ord)
    where public.catalog_identity_key(item.name) is not null
    order by item.ord
  ), '، '), '');
$function$;

CREATE OR REPLACE FUNCTION public.website_feedback_normalize(p_body text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  v_ws text := chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32)
    || chr(133) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202)
    || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
begin
  return regexp_replace(
    coalesce(p_body, ''),
    '^[' || v_ws || ']+|[' || v_ws || ']+$',
    '',
    'g'
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.book_price_batch_new_cents(p_old_cents bigint, p_direction text, p_percent_bp bigint, p_fixed_cents bigint)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case when p_direction = 'up'
    then (p_old_cents * (10000 + p_percent_bp) + p_fixed_cents * 10000 + 5000) / 10000
    else (p_old_cents * (10000 - p_percent_bp) - p_fixed_cents * 10000 + 5000) / 10000
  end
$function$;

CREATE OR REPLACE FUNCTION public.create_member_order(p_order_no text, p_items jsonb, p_customer_name text DEFAULT ''::text, p_customer_phone text DEFAULT ''::text, p_customer_city text DEFAULT ''::text, p_customer_address text DEFAULT ''::text, p_delivery_method text DEFAULT ''::text, p_customer_note text DEFAULT ''::text)
 RETURNS SETOF orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.create_member_volume_order(p_order_no text, p_quote jsonb, p_customer_name text DEFAULT ''::text, p_customer_phone text DEFAULT ''::text, p_customer_city text DEFAULT ''::text, p_customer_address text DEFAULT ''::text, p_delivery_method text DEFAULT ''::text, p_customer_note text DEFAULT ''::text)
 RETURNS SETOF orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.submit_website_feedback(p_id uuid, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_text text := public.website_feedback_normalize(p_body);
  v_status text;
  v_user uuid;
  v_body text;
  v_created timestamptz;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_id is null then
    raise exception 'Feedback id is required' using errcode = '22023';
  end if;
  if char_length(v_text) < 1 or char_length(v_text) > 2000 then
    raise exception 'Feedback text is empty or too long' using errcode = '22023';
  end if;
  select p.status into v_status
  from public.profiles p
  where p.id = v_uid;
  if not found or v_status is distinct from 'active' then
    raise exception 'Member permission required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_id::text)::bigint);

  select f.user_id, f.body, f.created_at
    into v_user, v_body, v_created
  from public.website_feedback f
  where f.id = p_id;

  if found then
    if v_user = v_uid and v_body = v_text then
      return jsonb_build_object('id', p_id, 'created_at', v_created, 'replayed', true);
    end if;
    raise exception 'Feedback submission does not match' using errcode = '23505';
  end if;

  begin
    insert into public.website_feedback (id, user_id, body)
    values (p_id, v_uid, v_text)
    returning created_at into v_created;
  exception
    when unique_violation then
      select f.user_id, f.body, f.created_at
        into v_user, v_body, v_created
      from public.website_feedback f
      where f.id = p_id;
      if v_user = v_uid and v_body = v_text then
        return jsonb_build_object('id', p_id, 'created_at', v_created, 'replayed', true);
      end if;
      raise exception 'Feedback submission does not match' using errcode = '23505';
  end;

  return jsonb_build_object('id', p_id, 'created_at', v_created, 'replayed', false);
end;
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_orders_reject_set_only_volume()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_set_only_group(p_book_id bigint)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT g.id
  FROM public.book_volume_group_members AS m
  JOIN public.book_volume_groups AS g ON g.id = m.group_id
  WHERE m.book_id = p_book_id
    AND g.sold_as_set_only
    AND g.is_public
    AND g.is_active;
$function$;

CREATE OR REPLACE FUNCTION public.is_member_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'active');
$function$;
