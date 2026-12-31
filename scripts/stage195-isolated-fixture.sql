-- Stage 195 isolated fixture: the tables the three functions read, made-up rows for their edge cases, and the helper
-- functions and the three old functions as they were live on 2026-12-31. Not for production.
set client_min_messages = warning;
create schema private; create schema auth;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create function auth.uid() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{"aal":"aal2"}'::jsonb $$;
create function public.is_kutadgu_admin() returns boolean language sql stable as $$ select true $$;

create table public.books (id bigint not null, title text not null, author text, category text, price numeric(10,2) not null, image_url text, description text, created_at timestamp with time zone not null, source text not null, is_active boolean not null, is_new boolean not null, is_recommended boolean not null, is_bestseller boolean not null, sales_count integer not null, is_featured boolean not null, isbn text not null, legacy_id text, updated_at timestamp with time zone not null, translator text, publisher text, stock integer not null, submission_status text not null, stock_status text);
create table public.book_volume_groups (id bigint not null, slug text, title text not null, author text not null, category text not null, source text not null, description text not null, complete_set_price numeric(12,2), representative_book_id bigint, is_active boolean not null, is_public boolean not null, revision bigint not null, created_at timestamp with time zone not null, updated_at timestamp with time zone not null, public_slug text not null, sold_as_set_only boolean not null);
create table public.book_volume_group_members (group_id bigint not null, book_id bigint not null, position smallint not null, volume_label text not null, created_at timestamp with time zone not null);
create table public.book_credits (book_id bigint not null, identity_id uuid not null, role text not null, position smallint not null);
create table public.catalog_identities (id uuid not null, display_name text not null, name_key text not null, created_at timestamp with time zone not null, web_slug text not null);
create table public.reading_author_merges (identity_id uuid not null, into_id uuid not null, created_at timestamp with time zone not null, created_by uuid);
create table public.reading_author_profiles (identity_id uuid not null, bio text not null, photo_path text, updated_at timestamp with time zone not null);
create table public.reading_editions (id uuid primary key, edition_key text not null unique, kind text not null, book_id bigint, title text, author text, cover_url text, status text not null, published_version_id uuid, published_at timestamptz, first_published_at timestamptz, audience text not null, locked boolean not null default false, locked_note text);
create table public.reading_versions (id uuid primary key, edition_id uuid not null, version text not null, status text not null, page_count integer, verified_at timestamptz, cover_key text, prep_params jsonb not null default '{}');
create table public.reading_pages (version_id uuid not null, page_id text not null, ord integer not null, primary key (version_id, page_id), unique (version_id, ord));
create table public.reading_view_stats (edition_id uuid primary key, total_readers bigint not null);
CREATE UNIQUE INDEX book_credits_pk ON public.book_credits USING btree (book_id, role, "position");
CREATE UNIQUE INDEX book_credits_identity_role_unique ON public.book_credits USING btree (book_id, identity_id, role);
CREATE UNIQUE INDEX book_credits_one_publisher_idx ON public.book_credits USING btree (book_id) WHERE (role = 'publisher'::text);
CREATE INDEX book_credits_identity_role_book_idx ON public.book_credits USING btree (identity_id, role, book_id);
CREATE UNIQUE INDEX book_volume_group_members_pkey ON public.book_volume_group_members USING btree (group_id, book_id);
CREATE UNIQUE INDEX book_volume_group_members_group_position_key ON public.book_volume_group_members USING btree (group_id, "position");
CREATE UNIQUE INDEX book_volume_group_members_book_key ON public.book_volume_group_members USING btree (book_id);
CREATE INDEX book_volume_group_members_group_order_idx ON public.book_volume_group_members USING btree (group_id, "position", book_id);
CREATE UNIQUE INDEX book_volume_groups_pkey ON public.book_volume_groups USING btree (id);
CREATE UNIQUE INDEX book_volume_groups_slug_uidx ON public.book_volume_groups USING btree (slug) WHERE (slug IS NOT NULL);
CREATE UNIQUE INDEX book_volume_groups_public_slug_uidx ON public.book_volume_groups USING btree (public_slug) WHERE (public_slug IS NOT NULL);
CREATE INDEX books_recommended_idx ON public.books USING btree (is_recommended, created_at DESC) WHERE (is_active = true);
CREATE INDEX books_new_manual_active_idx ON public.books USING btree (created_at DESC, id) WHERE ((is_active = true) AND (is_new = true));
CREATE INDEX books_recommended_true_active_idx ON public.books USING btree (created_at DESC, id) WHERE ((is_active = true) AND (is_recommended = true));
CREATE INDEX books_sales_count_active_idx ON public.books USING btree (sales_count DESC, id) WHERE (is_active = true);
CREATE INDEX books_new_override_created_idx ON public.books USING btree (is_new, created_at DESC) WHERE (is_active = true);
CREATE INDEX books_active_sales_count_idx ON public.books USING btree (sales_count DESC, id) WHERE (is_active = true);
CREATE INDEX books_new_selected_active_idx ON public.books USING btree (created_at DESC, id) WHERE ((is_active = true) AND (is_new = true));
CREATE INDEX books_recommended_selected_active_idx ON public.books USING btree (created_at DESC, id) WHERE ((is_active = true) AND (is_recommended = true));
CREATE INDEX books_active_new_manual_idx ON public.books USING btree (is_new, created_at DESC) WHERE (is_active = true);
CREATE INDEX books_active_recommended_manual_idx ON public.books USING btree (is_recommended, created_at DESC) WHERE (is_active = true);
CREATE UNIQUE INDEX catalog_identities_pkey ON public.catalog_identities USING btree (id);
CREATE UNIQUE INDEX catalog_identities_name_key_unique ON public.catalog_identities USING btree (name_key);
CREATE UNIQUE INDEX catalog_identities_web_slug_uidx ON public.catalog_identities USING btree (web_slug);
CREATE UNIQUE INDEX reading_author_merges_pkey ON public.reading_author_merges USING btree (identity_id);
CREATE UNIQUE INDEX reading_author_profiles_pkey ON public.reading_author_profiles USING btree (identity_id);

-- 420 books: several price, flag, source and category values, Uyghur text, long descriptions.
insert into public.books (id,title,author,category,price,image_url,description,created_at,source,is_active,is_new,is_recommended,
  is_bestseller,sales_count,is_featured,isbn,legacy_id,updated_at,translator,publisher,stock,submission_status,stock_status)
select n,
  w[1 + n % 12] || ' ' || w[1 + (n * 7) % 12] || case when n % 5 = 0 then ' ' || n else '' end,
  case when n % 37 = 0 then null else a[1 + n % 8] end,
  case when n % 41 = 0 then null else c[1 + n % 5] end,
  (5 + (n * 13) % 60)::numeric,
  case when n % 11 = 0 then null when n % 13 = 0 then '  ' else 'https://example.test/cover-' || n || '.webp' end,
  repeat('بۇ كىتاب ھەققىدە ئۇزۇن چۈشەندۈرۈش. ', 40 + n % 30),
  timestamptz '2026-01-01' + ((n * 37) % 300 || ' days')::interval,
  s[1 + n % 4], n % 17 <> 0, n % 6 = 0, n % 7 = 0, n % 8 = 0, (n * 3) % 50, n % 9 = 0,
  case when n % 10 = 0 then '9789944101124' when n % 23 = 0 then '7-228-03321-X' else '' end,
  case when n % 3 = 0 then 'legacy-' || n else null end,
  timestamptz '2026-02-01' + (n || ' hours')::interval,
  case when n % 14 = 0 then 'ئەخمەت تەرجىمان' end,
  case when n % 9 = 0 then 'شىنجاڭ خەلق نەشرىياتى' end,
  n % 4, case when n % 19 = 0 then 'pending' else 'approved' end,
  case when n % 21 = 0 then 'out' end
from generate_series(1, 420) n,
  (select array['تارىخ','رومان','شېئىر','لۇغەت','بالىلار','ھېكايە','داستان','گرامماتىكا','تېبابەت','ئىقتىساد','ئەدەبىيات','قىسسە'] w,
          array['ئابدۇرېھىم ئۆتكۈر','زوردۇن سابىر','تۇرغۇن ئالماس','ئەختەم ئۆمەر','مەمتىمىن ھوشۇر','يۈسۈپ خاس ھاجىپ','مەھمۇد قەشقەرى','نامەلۇم'] a,
          array['رومانلار','تارىخ','لۇغەت','بالىلار','دىنىي'] c,
          array['romanlar.html','tarikhiy-romanlar.html','dictionary.html','children.html'] s) x;
-- Volume sets: 1-4 are shown as one unit each; 5 has a gap, 6 is not public, 7 has a hidden member (their books stay single).
insert into public.book_volume_groups (id,slug,title,author,category,source,description,complete_set_price,representative_book_id,
  is_active,is_public,revision,created_at,updated_at,public_slug,sold_as_set_only)
select g, 'set-' || g, 'تولۇق توپلام ' || g, 'زوردۇن سابىر', 'رومانلار', 'romanlar.html', 'توپلامنىڭ چۈشەندۈرۈشى ' || g,
  case when g % 2 = 0 then 99.50 end, case when g % 3 = 0 then null else 100 + g * 10 + 1 end, true, g <> 6, 1,
  timestamptz '2026-03-01' + (g || ' days')::interval, timestamptz '2026-03-02', 'p' || g, g = 2
from generate_series(1, 7) g;
insert into public.book_volume_group_members (group_id,book_id,position,volume_label,created_at)
select g, 100 + g * 10 + p, case when g = 5 and p = 3 then 4 else p end, p || '-قىسىم', timestamptz '2026-03-01'
from generate_series(1, 7) g, generate_series(1, 3) p;
update public.books set is_active = true, submission_status = 'approved' where id between 111 and 173;
update public.books set is_active = false where id = 172;

-- Authors: 40 names; merged names (one of them a chain), placeholders, a name with no books.
insert into public.catalog_identities (id,display_name,name_key,created_at,web_slug)
select md5('i' || n)::uuid, case n when 8 then 'نامەلۇم' when 9 then 'يېزىلمىغان' else 'ئاپتور ' || lpad(n::text, 2, '0') end,
  'ئاپتور ' || lpad(n::text, 2, '0'), now(), 'a' || n from generate_series(1, 40) n;
insert into public.book_credits (book_id,identity_id,role,position)
select b, md5('i' || (1 + b % 30))::uuid, 'author', 1 from generate_series(1, 420) b;
insert into public.book_credits select b, md5('i' || (1 + (b * 7 + 3) % 30))::uuid, 'author', 2 from generate_series(1, 420, 9) b
  where (1 + (b * 7 + 3) % 30) <> (1 + b % 30);
insert into public.book_credits select b, md5('i' || (31 + b % 5))::uuid, 'translator', 1 from generate_series(1, 420, 6) b;
insert into public.book_credits select b, md5('i' || (36 + b % 3))::uuid, 'publisher', 1 from generate_series(1, 420, 7) b;
insert into public.reading_author_merges (identity_id,into_id,created_at) values
  (md5('i2')::uuid, md5('i1')::uuid, now()), (md5('i3')::uuid, md5('i1')::uuid, now()), (md5('i39')::uuid, md5('i1')::uuid, now()),
  (md5('i4')::uuid, md5('i5')::uuid, now()), (md5('i5')::uuid, md5('i6')::uuid, now());
insert into public.reading_author_profiles (identity_id,bio,photo_path,updated_at) values
  (md5('i1')::uuid, 'قىسقىچە تەرجىمىھالى', 'authors/1.webp', now()), (md5('i7')::uuid, '', null, now());

-- 120 reading editions: shop-book and digital kinds, every cover rule, hidden/preview/unverified ones, reader counts.
insert into public.reading_editions (id,edition_key,kind,book_id,title,author,cover_url,status,published_version_id,published_at,
  first_published_at,audience,locked,locked_note)
select md5('e' || n)::uuid, 'ed-' || n, case when n % 3 = 0 then 'digital' else 'book' end,
  case when n % 3 = 0 and n % 2 = 0 then null else n end,
  case when n % 33 = 0 then null else '  ئېلكىتاب ' || n || ' ' end, case when n % 27 = 0 then null else ' ئاپتور ' end,
  case when n % 12 = 0 then 'https://example.test/own-' || n || '.webp' end,
  case when n % 29 = 0 then 'hidden' else 'published' end, md5('v' || n)::uuid,
  timestamptz '2026-05-01' + (n || ' hours')::interval, timestamptz '2026-04-01',
  case when n % 31 = 0 then 'preview' else 'public' end, n % 8 = 0, case when n % 16 = 0 then 'تەييارلىنىۋاتىدۇ' end
from generate_series(1, 120) n;
update public.books set title = '   ' where id = 44;
insert into public.reading_versions (id,edition_id,version,status,page_count,verified_at,cover_key,prep_params)
select md5('v' || n)::uuid, md5('e' || n)::uuid, 'v1', case when n % 43 = 0 then 'processing' else 'prepared' end, 100 + n,
  case when n % 47 = 0 then null else now() end, case when n % 5 = 0 then 'cover/key' end,
  case when n % 10 = 0 then '{"useOwnCover": true}'::jsonb when n % 15 = 0 then '{"useOwnCover": "false"}' else '{}' end
from generate_series(1, 120) n;
insert into public.reading_pages (version_id,page_id,ord) select md5('v' || n)::uuid, 'p' || o, o from generate_series(1, 120) n, generate_series(1, 2) o where n % 26 <> 0;
insert into public.reading_view_stats select md5('e' || n)::uuid, (n * 9) % 120 from generate_series(1, 120, 2) n;

set check_function_bodies = off;
CREATE OR REPLACE FUNCTION private.kutadgu_isbn_forms(p_value text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_search_key(p_text text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_one_edit(a text, b text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_search_match(p_text text, p_query text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_search_near(p_text text, p_query text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_public_volume_groups()
 RETURNS TABLE(group_id bigint, slug text, title text, author text, category text, source text, description text, lowest_price numeric, complete_set_price numeric, set_price numeric, revision bigint, representative_book_id bigint, representative_image_url text, member_book_ids bigint[], member_count integer, is_new boolean, is_featured boolean, is_recommended boolean, is_bestseller boolean, sales_count bigint, created_at timestamp with time zone, updated_at timestamp with time zone, search_text text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH aggregated AS (
    SELECT
      g.id AS group_id,
      g.slug,
      g.title,
      g.author,
      g.category,
      g.source,
      g.description,
      g.complete_set_price,
      g.revision,
      g.representative_book_id,
      g.created_at AS group_created_at,
      g.updated_at AS group_updated_at,
      count(*)::integer AS member_count,
      count(DISTINCT m.position)::integer AS distinct_positions,
      min(m.position)::integer AS first_position,
      max(m.position)::integer AS last_position,
      max(m.book_id) FILTER (WHERE m.position = 1) AS first_book_id,
      bool_or(m.book_id = g.representative_book_id) AS representative_is_member,
      bool_and(
        b.is_active
        AND b.submission_status = 'approved'
        AND b.price IS NOT NULL
        AND b.price >= 0
      ) AS all_members_public,
      min(b.price) AS lowest_price,
      sum(b.price) AS member_price_sum,
      array_agg(m.book_id ORDER BY m.position) AS member_book_ids,
      bool_or(b.is_new) AS is_new,
      bool_or(b.is_featured) AS is_featured,
      bool_or(b.is_recommended) AS is_recommended,
      bool_or(b.is_bestseller) AS is_bestseller,
      sum(b.sales_count)::bigint AS sales_count,
      max(b.created_at) AS newest_member_at,
      max(b.updated_at) AS latest_member_at,
      concat_ws(
        ' ',
        g.title,
        g.author,
        g.category,
        g.source,
        g.description,
        string_agg(
          concat_ws(' ', b.title, b.author, b.category, b.isbn),
          ' ' ORDER BY m.position
        )
      ) AS search_text
    FROM public.book_volume_groups AS g
    JOIN public.book_volume_group_members AS m ON m.group_id = g.id
    JOIN public.books AS b ON b.id = m.book_id
    WHERE g.is_public
      AND g.is_active
      AND g.slug IS NOT NULL
      AND btrim(g.slug) <> ''
    GROUP BY
      g.id, g.slug, g.title, g.author, g.category, g.source, g.description,
      g.complete_set_price, g.revision, g.representative_book_id, g.created_at, g.updated_at
  )
  SELECT
    a.group_id,
    a.slug,
    a.title,
    a.author,
    a.category,
    a.source,
    a.description,
    a.lowest_price,
    a.complete_set_price,
    CASE
      WHEN a.complete_set_price IS NOT NULL THEN a.complete_set_price
      ELSE a.member_price_sum
    END AS set_price,
    a.revision,
    coalesce(a.representative_book_id, a.first_book_id) AS representative_book_id,
    representative.image_url AS representative_image_url,
    a.member_book_ids,
    a.member_count,
    a.is_new,
    a.is_featured,
    a.is_recommended,
    a.is_bestseller,
    a.sales_count,
    greatest(a.group_created_at, a.newest_member_at) AS created_at,
    greatest(a.group_updated_at, a.latest_member_at) AS updated_at,
    a.search_text
  FROM aggregated AS a
  JOIN public.books AS representative
    ON representative.id = coalesce(a.representative_book_id, a.first_book_id)
  WHERE a.member_count BETWEEN 2 AND 100
    AND a.distinct_positions = a.member_count
    AND a.first_position = 1
    AND a.last_position = a.member_count
    AND a.all_members_public
    AND (
      a.representative_book_id IS NULL
      OR coalesce(a.representative_is_member, false)
    );
$function$;

CREATE OR REPLACE FUNCTION private.kutadgu_public_catalog_units()
 RETURNS TABLE(unit_id text, kind text, book_id bigint, group_id bigint, slug text, title text, author text, category text, source text, description text, price numeric, complete_set_price numeric, set_price numeric, image_url text, stock integer, stock_status text, representative_book_id bigint, member_count integer, member_book_ids bigint[], is_new boolean, is_featured boolean, is_recommended boolean, is_bestseller boolean, sales_count bigint, created_at timestamp with time zone, updated_at timestamp with time zone, search_text text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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

CREATE OR REPLACE FUNCTION private.reading_author_ids(p_root uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p_root UNION SELECT m.identity_id FROM public.reading_author_merges m WHERE m.into_id = p_root
$function$;

CREATE OR REPLACE FUNCTION private.reading_author_placeholder(p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT btrim(coalesce(p_name, '')) IN ('', 'نامەلۇم', 'يېزىلمىغان')
$function$;

CREATE OR REPLACE FUNCTION public._reading_require_admin()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'Admin permission required' USING errcode = '42501';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING errcode = '42501';
  END IF;
  RETURN auth.uid();
END
$function$;

CREATE OR REPLACE FUNCTION public._reading_generated_cover(p_edition reading_editions)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/cover/cover.webp'
  FROM public.reading_versions v
  WHERE v.id = p_edition.published_version_id AND v.cover_key IS NOT NULL
$function$;

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition reading_editions)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        -- the shop image wins; then the generated cover; then (as for digital editions) the first page of the PUBLISHED version
        'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                          nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition),
                          (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                           FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                           WHERE v.id = p_edition.published_version_id)), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                        p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId',
        -- a reading book linked to its printed copy: the shop book, only while it is approved
        (SELECT b.id FROM public.books b WHERE b.id = p_edition.book_id AND b.submission_status = 'approved'))
  END
$function$;

CREATE OR REPLACE FUNCTION public.reading_public_editions()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at, 'firstPublishedAt', e.first_published_at,
      'locked', e.locked, 'lockedNote', e.locked_note
    ) || CASE WHEN coalesce(rs.total_readers, 0) > 50 THEN jsonb_build_object('readerCount', rs.total_readers) ELSE '{}'::jsonb END AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    LEFT JOIN public.reading_view_stats rs ON rs.edition_id = e.id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND e.audience = 'public' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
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

CREATE OR REPLACE FUNCTION public.reading_admin_authors()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(x.item ORDER BY x.name) FROM (
    SELECT i.display_name AS name, jsonb_build_object('id', i.id, 'name', i.display_name, 'bio', coalesce(a.bio, ''), 'photo', a.photo_path,
      'books', (SELECT count(DISTINCT c.book_id) FROM public.book_credits c WHERE c.role = 'author' AND c.identity_id IN (SELECT private.reading_author_ids(i.id))),
      'merged', coalesce((SELECT jsonb_agg(jsonb_build_object('id', j.id, 'name', j.display_name) ORDER BY j.display_name)
                 FROM public.reading_author_merges m JOIN public.catalog_identities j ON j.id = m.identity_id WHERE m.into_id = i.id), '[]'::jsonb)) AS item
    FROM public.catalog_identities i
    LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id
    WHERE NOT EXISTS (SELECT 1 FROM public.reading_author_merges m WHERE m.identity_id = i.id) AND NOT private.reading_author_placeholder(i.display_name)
      AND EXISTS (SELECT 1 FROM public.book_credits c WHERE c.role = 'author' AND c.identity_id IN (SELECT private.reading_author_ids(i.id)))
  ) x), '[]'::jsonb);
END
$function$;

revoke all on function public.reading_public_editions(), public.query_public_book_catalog(jsonb), public.reading_admin_authors() from public;
grant execute on function public.reading_public_editions(), public.query_public_book_catalog(jsonb) to anon, authenticated;
grant execute on function public.reading_admin_authors() to authenticated;
analyze;
