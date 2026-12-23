-- What STAGE168 meets in production but the reading fixture does not have. Never production.
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, full_name text);
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'prepared',
  delivery_method text
);
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA net;
CREATE TABLE net.t_calls (url text, headers jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, headers jsonb DEFAULT '{}'::jsonb) RETURNS bigint
LANGUAGE sql AS $$ INSERT INTO net.t_calls VALUES (url, headers) RETURNING 1::bigint $$;
INSERT INTO auth.users (id) VALUES ('44444444-4444-4444-8444-444444444444');
INSERT INTO public.profiles (id, full_name) VALUES ('11111111-1111-4111-8111-111111111111', 'ئەزا بىر'), ('33333333-3333-4333-8333-333333333333', 'x@y.test');
-- published editions without going through a whole upload
DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.reading_editions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%published_version_id%' LOOP
    EXECUTE format('ALTER TABLE public.reading_editions DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES
  ('dg-open', 'digital', 'Open book', 'published', 'public'),
  ('dg-hidden', 'digital', 'Hidden book', 'hidden', 'public');
