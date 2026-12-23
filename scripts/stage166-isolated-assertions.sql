-- Stage 166 assertions (run after the stage 156, 157 and 159 assertions, whose helpers it uses). Never production.
\set TOKEN 'runner-token-0123456789abcdef0123456789abcdef'
\set ADMIN '22222222-2222-4222-8222-222222222222'
CREATE FUNCTION public.t_admin(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  EXECUTE p_sql INTO r;
  RESET ROLE;
  RETURN r;
END $$;
UPDATE public.reading_jobs SET status = 'succeeded' WHERE status IN ('queued', 'running');
SELECT public.t_upload('dg-t166a', 'production') AS va \gset
SELECT public.t_upload('dg-t166b', 'production') AS vb \gset
SELECT edition_id AS ea FROM public.reading_versions WHERE id = :'va' \gset
SELECT edition_id AS eb FROM public.reading_versions WHERE id = :'vb' \gset

-- 1. the list tells how far each book is
SELECT public.t_check(public._reading_progress_json(:'ea')#>>'{version,job,status}' = 'queued', 'a waiting book says so');
SELECT public.reading_runner_claim(:'TOKEN', 'r', 'production')->>'jobId' AS ja \gset
SELECT public.reading_runner_progress(:'TOKEN', :'ja', 120, 300);
SELECT public.t_check(public._reading_progress_json(:'ea')#>'{version,job}' = '{"status":"running","done":120,"total":300}'::jsonb, '120 / 300');
SELECT public.t_check(public.reading_runner_job_state(:'TOKEN', :'ja') = 'running', 'running job');
SELECT public.t_check((SELECT count(*) FROM jsonb_array_elements(public.t_admin('SELECT public.reading_admin_books(200)')) x WHERE x#>>'{version,job,done}' = '120') = 1, 'the list carries it');

-- 2. only a signed-in admin with the second step may cancel
SELECT public.t_check(NOT has_function_privilege('anon', 'public.reading_admin_cancel_preparation(uuid)', 'EXECUTE'), 'anon cannot cancel');
DO $$ BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_cancel_preparation(%L)', gen_random_uuid()), '');
  RESET ROLE;
END $$;

-- 3. cancelling a book that is being prepared
SELECT public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', :'ea')) AS c \gset
SELECT public.t_check((:'c'::jsonb)->>'state' = 'cancelled' AND (:'c'::jsonb)->>'wasRunning' = 'true' AND (:'c'::jsonb)->>'sourceKey' LIKE 'reading-source/%', 'cancelled');
SELECT public.t_check((SELECT status FROM public.reading_versions WHERE id = :'va') = 'discarded', 'version discarded');
SELECT public.t_check(public.reading_runner_job_state(:'TOKEN', :'ja') = 'stopped', 'the runner is told');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, %L)', :'TOKEN', :'ja', '{}'), 'not running');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_fail(%L, %L, %L, true)', :'TOKEN', :'ja', 'x'), 'not running');
SELECT public.t_check(NOT EXISTS (SELECT 1 FROM public.reading_jobs WHERE version_id = :'va' AND status IN ('queued', 'running')), 'nothing is queued again');
SELECT public.t_check(public._reading_progress_json(:'ea')->'version' = 'null'::jsonb, 'an empty line is left');
SELECT public.t_check(public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', :'ea'))->>'state' = 'nothing', 'a repeat is harmless');
SELECT public.t_check(public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', gen_random_uuid()))->>'state' = 'nothing', 'unknown edition');

-- 4. the next book goes on, and a waiting book can be cancelled before it starts
SELECT public.t_check(public.reading_runner_pending(:'TOKEN', 'production') = 1, 'the other book still waits');
SELECT public.t_check(public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', :'eb'))->>'wasRunning' = 'false', 'waiting book cancelled');
SELECT public.t_check(public.reading_runner_pending(:'TOKEN', 'production') = 0, 'nothing waits');
SELECT public.t_check(public.reading_runner_claim(:'TOKEN', 'r', 'production') IS NULL, 'a cancelled book is never claimed');
SELECT public.t_check(public.reading_runner_job_state(:'TOKEN', gen_random_uuid()) = 'stopped', 'a deleted job is stopped');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_job_state(%L, %L)', 'wrong', :'ja'), 'not authorised');

-- an attempt that lost its lease is replaced, not stopped: its PDF is still needed
SELECT public.t_upload('dg-t166c', 'production') AS vc \gset
SELECT public.reading_runner_claim(:'TOKEN', 'r', 'production')->>'jobId' AS jc \gset
SELECT public.reading_runner_fail(:'TOKEN', :'jc', 'lost', true);
SELECT public.t_check(public.reading_runner_job_state(:'TOKEN', :'jc') = 'replaced', 'a replaced attempt');

-- 5. prepared, published and unfinished uploads are never touched
SET session_replication_role = replica;   -- the fixture row is made public without the publish guard
UPDATE public.reading_versions SET status = 'prepared' WHERE id = :'vb';
UPDATE public.reading_editions SET status = 'published', audience = 'public', published_version_id = :'vb' WHERE id = :'eb';
SET session_replication_role = origin;
SELECT to_jsonb(e) AS before FROM public.reading_editions e WHERE id = :'eb' \gset
SELECT public.t_check(public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', :'eb'))->>'state' = 'prepared', 'a finished book is refused');
SELECT public.t_check((SELECT to_jsonb(e) = :'before'::jsonb FROM public.reading_editions e WHERE id = :'eb'), 'a public book is unchanged');
UPDATE public.reading_versions SET status = 'uploading' WHERE id = :'vb';
SELECT public.t_check(public.t_admin(format('SELECT public.reading_admin_cancel_preparation(%L)', :'eb'))->>'state' = 'uploading', 'an unfinished upload is only reported');
DO $$ BEGIN RAISE NOTICE 'PASS stage 166 progress in the list, cancel while waiting or preparing'; END $$;
