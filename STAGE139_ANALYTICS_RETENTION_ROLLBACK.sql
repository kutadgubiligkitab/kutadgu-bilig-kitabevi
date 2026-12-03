-- Rollback of Stage 139. Unschedules the job (if present), drops the purge and status functions and the run log.
-- It does NOT restore any analytics row deleted by earlier runs (deletion is permanent). Safe to run more than once.
BEGIN;
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'analytics-retention') THEN
    PERFORM cron.unschedule('analytics-retention');
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.admin_analytics_retention_status();
DROP FUNCTION IF EXISTS public.purge_expired_analytics(timestamptz, integer);
DROP FUNCTION IF EXISTS private.analytics_retention_cutoff(timestamptz);
DROP TABLE IF EXISTS private.analytics_retention_runs;
COMMIT;
