-- Stage 145 rollback: removes the two list/show functions. Touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
BEGIN;
DROP FUNCTION IF EXISTS public.reading_admin_show(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_admin_books(integer);
COMMIT;
