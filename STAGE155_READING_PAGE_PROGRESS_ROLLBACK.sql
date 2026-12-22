-- Rollback of Stage 155. The runner ignores a missing progress function, so preparation keeps working.
BEGIN;
DROP FUNCTION IF EXISTS public.reading_admin_job_progress(uuid);
DROP FUNCTION IF EXISTS public.reading_runner_progress(text, uuid, integer, integer);
ALTER TABLE public.reading_jobs DROP COLUMN IF EXISTS pages_done, DROP COLUMN IF EXISTS pages_total;
COMMIT;
