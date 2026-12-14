-- Stage 139 scheduling. STATUS: PREPARED, NOT APPLIED. Running this file ENABLES a recurring production job that DELETES analytics
-- rows older than 12 calendar months. Apply only after STAGE139_ANALYTICS_RETENTION.sql is applied and the owner approves.
-- pg_cron is already installed in the production project (it runs the UGC report retention job `ugc-report-retention`).
-- Schedule: hourly at minute 41 (UTC), up to 5000 expired rows per table per run. Re-running this file replaces the job of the same
-- name (one job). Today no row is older than 12 months (oldest 2026-08-27), so the first deleting run happens on or after 2027-08-27.
-- Failure visibility: select status, return_message, start_time from cron.job_run_details
--                      where jobid = (select jobid from cron.job where jobname = 'analytics-retention') order by start_time desc limit 24;
-- and public.admin_analytics_retention_status() (`overdue`).
BEGIN;
SELECT cron.schedule('analytics-retention', '41 * * * *', $job$select public.purge_expired_analytics()$job$);
COMMIT;
-- Stop the job (nothing else changes):  select cron.unschedule('analytics-retention');
