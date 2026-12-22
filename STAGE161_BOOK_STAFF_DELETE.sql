-- ============================================================================
-- Kutadgu Bilig — Stage 161: permanent removal of a disabled book-entry staff member
-- MANUAL / REVIEWED APPLY ONLY. Repeat-safe. Rollback: STAGE161_BOOK_STAFF_DELETE_ROLLBACK.sql
--
-- A removed staff member is only marked (deleted_at, deleted_by). The row, the account,
-- the profile and books.submitted_by stay, so the "added by" history is unchanged.
-- Only staff access ends: the customer account, cart and orders are not touched.
-- A removed member cannot be added or enabled again.
--
-- Depends on: STAGE92_BOOK_STAFF_SECURITY.sql
-- ============================================================================

BEGIN;

ALTER TABLE public.book_staff_users
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS deleted_by uuid NULL;

ALTER TABLE public.book_staff_users DROP CONSTRAINT IF EXISTS book_staff_users_deleted_inactive_chk;
ALTER TABLE public.book_staff_users
  ADD CONSTRAINT book_staff_users_deleted_inactive_chk CHECK (deleted_at IS NULL OR active = false);

CREATE OR REPLACE FUNCTION public.is_kutadgu_book_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.book_staff_users
    WHERE user_id = auth.uid()
      AND active = true
      AND deleted_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.add_kutadgu_book_staff(p_email text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $addstaff$
DECLARE
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_user_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF v_email = '' OR position('@' in v_email) = 0 THEN
    RAISE EXCEPTION 'Valid email is required' USING ERRCODE = '22023';
  END IF;

  SELECT u.id INTO v_user_id
  FROM auth.users u
  WHERE lower(u.email) = v_email
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.book_staff_users WHERE user_id = v_user_id AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Book staff user was deleted' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.book_staff_users (user_id, active, created_by)
  VALUES (v_user_id, true, auth.uid())
  ON CONFLICT (user_id) DO UPDATE SET active = true;

  RETURN v_user_id;
END;
$addstaff$;

CREATE OR REPLACE FUNCTION public.set_kutadgu_book_staff_active(p_user_id uuid, p_active boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $setstaff$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_active IS NULL THEN
    RAISE EXCEPTION 'user_id and active are required' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.book_staff_users WHERE user_id = p_user_id AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Book staff user was deleted' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.book_staff_users WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'Book staff user not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.book_staff_users SET active = p_active WHERE user_id = p_user_id;
END;
$setstaff$;

CREATE OR REPLACE FUNCTION public.delete_kutadgu_book_staff(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $delstaff$
DECLARE
  v_row public.book_staff_users;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row FROM public.book_staff_users WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Book staff user not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  IF v_row.active THEN
    RAISE EXCEPTION 'Disable the book staff user first' USING ERRCODE = '55000';
  END IF;

  UPDATE public.book_staff_users
     SET deleted_at = now(), deleted_by = auth.uid()
   WHERE user_id = p_user_id;
END;
$delstaff$;

REVOKE ALL ON FUNCTION public.delete_kutadgu_book_staff(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_kutadgu_book_staff(uuid) TO authenticated;

COMMIT;
