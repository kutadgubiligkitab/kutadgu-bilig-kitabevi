-- What STAGE169 meets in production but the earlier fixtures do not have: the catalog author records and file storage. Never production.
CREATE FUNCTION public.catalog_identity_key(p_name text) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT nullif(btrim(normalize(coalesce(p_name, ''), NFC)), '') $$;

CREATE TABLE public.catalog_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  name_key text NOT NULL UNIQUE
);
CREATE TABLE public.book_credits (
  book_id bigint NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES public.catalog_identities(id),
  role text NOT NULL,
  position integer NOT NULL DEFAULT 1,
  PRIMARY KEY (book_id, identity_id, role)
);
INSERT INTO public.catalog_identities (id, display_name, name_key) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'زوردۇن سابىر', 'زوردۇن سابىر'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'زۇردۇن سابىر', 'زۇردۇن سابىر'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 'ئەختەم ئۆمەر', 'ئەختەم ئۆمەر'),
  ('aaaaaaaa-0000-4000-8000-000000000009', 'نامەلۇم', 'نامەلۇم');
INSERT INTO public.book_credits (book_id, identity_id, role) VALUES
  (1, 'aaaaaaaa-0000-4000-8000-000000000001', 'author'),
  (2, 'aaaaaaaa-0000-4000-8000-000000000002', 'author'),
  (3, 'aaaaaaaa-0000-4000-8000-000000000003', 'author'),
  (4, 'aaaaaaaa-0000-4000-8000-000000000009', 'author');

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text NOT NULL REFERENCES storage.buckets(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket_id, name)
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT INSERT ON storage.objects TO authenticated;

-- two free books that are books of the shop, one of them already out
INSERT INTO public.reading_editions (edition_key, kind, book_id, status, audience, published_at) VALUES
  ('bk-1', 'book', 1, 'published', 'public', now() - interval '1 day'),
  ('bk-2', 'book', 2, 'draft', 'public', NULL);
