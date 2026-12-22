-- Rollback of Stage 154. Versions already queued keep their stored page choice.
BEGIN;
DROP FUNCTION IF EXISTS public.reading_admin_set_prep_params(uuid, integer[], integer);
COMMIT;
