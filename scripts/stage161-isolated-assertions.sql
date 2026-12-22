-- Assertions for STAGE161, run by scripts/stage161-isolated-run.sh.
\set ON_ERROR_STOP on
CREATE FUNCTION test.as_user(p_sub text, p_aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS
$$ SELECT set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'aal', p_aal)::text, false) $$;
-- the error text of a statement run as a signed-in user, or 'ok'
CREATE FUNCTION test.try(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;
CREATE FUNCTION test.expect(p_what text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL %: got %, expected %', p_what, p_got, p_want; END IF;
  RAISE NOTICE 'PASS %', p_what;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO anon, authenticated;

\set admin 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
\set staff 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
\set other 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
\set del 'SELECT public.delete_kutadgu_book_staff(''bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'')'

SET ROLE authenticated;
SELECT test.as_user(:'admin');
SELECT test.expect('admin adds staff', test.try($q$SELECT public.add_kutadgu_book_staff('staff@example.test')$q$), 'ok');
SELECT test.expect('an active member cannot be deleted', test.try(:'del'), 'Disable the book staff user first');
SELECT test.expect('admin disables', test.try($q$SELECT public.set_kutadgu_book_staff_active('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false)$q$), 'ok');
SELECT test.as_user(:'admin', 'aal1');
SELECT test.expect('delete needs two-step login', test.try(:'del'), 'AAL2 required');
SELECT test.as_user(:'other');
SELECT test.expect('delete needs an admin', test.try(:'del'), 'Admin permission required');
RESET ROLE; SET ROLE anon;
SELECT test.expect('anon cannot call delete', test.try(:'del'), 'permission denied for function delete_kutadgu_book_staff');
RESET ROLE; SET ROLE authenticated;
SELECT test.as_user(:'admin');
SELECT test.expect('admin deletes a disabled member', test.try(:'del'), 'ok');
SELECT test.expect('deleting twice is harmless', test.try(:'del'), 'ok');
SELECT test.expect('a deleted member cannot be added again', test.try($q$SELECT public.add_kutadgu_book_staff('staff@example.test')$q$), 'Book staff user was deleted');
SELECT test.expect('a deleted member cannot be enabled again', test.try($q$SELECT public.set_kutadgu_book_staff_active('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true)$q$), 'Book staff user was deleted');
SELECT test.expect('an unknown id is refused', test.try($q$SELECT public.delete_kutadgu_book_staff('cccccccc-cccc-4ccc-8ccc-cccccccccccc')$q$), 'Book staff user not found');
SELECT test.as_user(:'staff');
SELECT test.expect('a deleted member has no staff access', public.is_kutadgu_book_staff()::text, 'false');
RESET ROLE;
SELECT test.expect('the row, the account and the history stay', (SELECT count(*)::text FROM public.book_staff_users WHERE deleted_at IS NOT NULL AND deleted_by = :'admin' AND NOT active)
  || '/' || (SELECT count(*)::text FROM auth.users) || '/' || (SELECT submitted_by::text FROM public.books WHERE id = 1), '1/3/' || :'staff');
SELECT test.expect('even the owner cannot make a deleted row active', (test.try($q$UPDATE public.book_staff_users SET active = true$q$) LIKE '%book_staff_users_deleted_inactive_chk%')::text, 'true');
