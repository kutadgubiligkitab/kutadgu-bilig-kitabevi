-- Stage 141 rollback: removes everything STAGE141_FREE_READING.sql created. MANUAL REVIEW/APPLY ONLY.
-- Touches only reading_* tables/functions. public.books and every other existing object are left untouched.
-- DESTRUCTIVE: deletes reading editions, versions, page lists, permission records, jobs and runner tokens.
-- Before running: export what you need (select * from public.reading_editions / reading_permissions) and, if R2 holds data,
-- delete the private-bucket prefixes reading-source/ and reading-pages/ separately (this SQL cannot reach R2).
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.reading_public_asset(text, text, text, text);
DROP FUNCTION IF EXISTS public.reading_public_edition(text);
DROP FUNCTION IF EXISTS public.reading_public_editions();
DROP FUNCTION IF EXISTS public.reading_runner_retention_purge(text, uuid, text, interval);
DROP FUNCTION IF EXISTS public.reading_runner_retention_snapshot(text);
DROP FUNCTION IF EXISTS public.reading_runner_pending(text);
DROP FUNCTION IF EXISTS public.reading_runner_fail(text, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.reading_runner_complete(text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.reading_runner_heartbeat(text, uuid);
DROP FUNCTION IF EXISTS public.reading_runner_claim(text, text);
DROP FUNCTION IF EXISTS public._reading_runner_ok(text);
DROP FUNCTION IF EXISTS public.reading_admin_list(integer, integer);
DROP FUNCTION IF EXISTS public.reading_admin_hide(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_publish(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_admin_preview_asset(uuid, text, text);
DROP FUNCTION IF EXISTS public.reading_admin_preview_manifest(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_discard_version(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_retry_preparation(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_abort_upload(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_complete_upload(uuid, bigint);
DROP FUNCTION IF EXISTS public.reading_admin_record_part(uuid, integer, text, bigint);
DROP FUNCTION IF EXISTS public.reading_admin_open_upload(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_upload_state(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_attach_r2_upload(uuid, text);
DROP FUNCTION IF EXISTS public.reading_admin_begin_version(uuid, text, bigint, integer);
DROP FUNCTION IF EXISTS public.reading_admin_set_permission(uuid, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.reading_admin_update_digital(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.reading_admin_create_digital(text, text, text);
DROP FUNCTION IF EXISTS public.reading_admin_ensure_edition_for_book(bigint);
DROP FUNCTION IF EXISTS public.reading_admin_get(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_get_for_book(bigint);
DROP FUNCTION IF EXISTS public._reading_version_json(public.reading_versions, public.reading_editions);
DROP FUNCTION IF EXISTS public._reading_enqueue(uuid);
DROP FUNCTION IF EXISTS public._reading_meta(public.reading_editions);
DROP FUNCTION IF EXISTS public._reading_event(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public._reading_require_admin();

DROP TABLE IF EXISTS public.reading_events;
DROP TABLE IF EXISTS public.reading_runner_tokens;
DROP TABLE IF EXISTS public.reading_jobs;
DROP TABLE IF EXISTS public.reading_permissions;
DROP TABLE IF EXISTS public.reading_upload_parts;
DROP TABLE IF EXISTS public.reading_uploads;
DROP TABLE IF EXISTS public.reading_pages;
ALTER TABLE IF EXISTS public.reading_editions DROP CONSTRAINT IF EXISTS reading_editions_published_version_fk, DROP CONSTRAINT IF EXISTS reading_editions_previous_version_fk;
DROP TABLE IF EXISTS public.reading_versions;
DROP TABLE IF EXISTS public.reading_editions;

COMMIT;
