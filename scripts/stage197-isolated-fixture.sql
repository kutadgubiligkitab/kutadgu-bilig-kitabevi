-- For the Stage 197 tests, on a throwaway database only: the order, feedback and set tables as the functions use them.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE public.orders
  ADD COLUMN items jsonb NOT NULL DEFAULT '[]', ADD COLUMN total numeric(12,2) NOT NULL DEFAULT 0, ADD COLUMN total_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN customer_name text DEFAULT '', ADD COLUMN customer_phone text DEFAULT '', ADD COLUMN customer_city text DEFAULT '',
  ADD COLUMN customer_address text DEFAULT '', ADD COLUMN customer_note text DEFAULT '',
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN stock_committed boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX orders_order_no_key ON public.orders (order_no);
CREATE INDEX orders_user_created_idx ON public.orders (user_id, created_at DESC);
CREATE TABLE public.website_feedback (id uuid PRIMARY KEY, user_id uuid, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.book_volume_groups (id bigint PRIMARY KEY, sold_as_set_only boolean NOT NULL, is_public boolean NOT NULL, is_active boolean NOT NULL);
CREATE TABLE public.book_volume_group_members (group_id bigint NOT NULL, book_id bigint NOT NULL);
-- stands in for the real quote: whatever is sent is quoted as one copy
CREATE FUNCTION public.quote_book_volume_cart(p_items jsonb) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT jsonb_build_object('items', p_items, 'total', 10, 'total_qty', 1, 'fingerprint', 'fp') $$;
