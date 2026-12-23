-- Rollback for Stage 164. Removes only the function. Note: the Worker from the same release refuses every preview delete while the
-- function is missing (it fails closed), so roll the Worker back first.

BEGIN;

DROP FUNCTION IF EXISTS public.reading_admin_published_refs(uuid[], uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
