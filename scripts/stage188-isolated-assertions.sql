-- Stage 188 assertions (run after the stage 156, 157 and 159 assertions, whose helpers they use). Never production.
\set TOKEN 'runner-token-0123456789abcdef0123456789abcdef'
UPDATE public.reading_jobs SET status = 'succeeded' WHERE status IN ('queued', 'running');
SELECT public.t_upload('dg-t188a', 'production') AS va \gset
SELECT edition_id AS ea FROM public.reading_versions WHERE id = :'va' \gset
SELECT public.reading_runner_claim(:'TOKEN', 'r', 'production')->>'jobId' AS ja \gset

-- a result of n pages; f_* break one page to check the messages
CREATE FUNCTION public.t_result(p_version uuid, n int, f_ord int DEFAULT 0, f_dup int DEFAULT 0, f_fit int DEFAULT 0, f_zoom int DEFAULT 0)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('sourcePages', n, 'sourceSha256', repeat('a', 64), 'report', jsonb_build_object('verified', true),
    'pages', (SELECT jsonb_agg(jsonb_build_object(
        'ord', CASE WHEN i = f_ord THEN i + 1 ELSE i END,
        'id', 'p' || CASE WHEN i = f_dup THEN 1 ELSE i END,
        'blank', i % 50 = 0, 'fp', lpad(to_hex(i), 16, '0'),
        'fit', jsonb_build_object('key', CASE WHEN i = f_fit THEN 'elsewhere/' ELSE 'reading-pages/' || p_version || '/a1/' END || i || '.fit.webp', 'w', 800, 'h', 1131, 'bytes', 40000),
        'zoom', CASE WHEN i % 7 = 0 THEN 'null'::jsonb ELSE jsonb_build_object('key', CASE WHEN i = f_zoom THEN 'elsewhere/' ELSE 'reading-pages/' || p_version || '/a1/' END || i || '.zoom.webp', 'w', 1600, 'h', 2262, 'bytes', 120000) END)
      ORDER BY i) FROM generate_series(1, n) i))
$$;

-- 1. a faulty list is refused with the same words as before, the first faulty page first, and nothing is written
SELECT public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, public.t_result(%L, 20, 5, 9))', :'TOKEN', :'ja', :'va'), 'expected 5, got 6');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, public.t_result(%L, 20, 12, 9))', :'TOKEN', :'ja', :'va'), 'Duplicate page identity p1');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, public.t_result(%L, 20, 0, 0, 4, 9))', :'TOKEN', :'ja', :'va'), 'Page image key outside');
SELECT public.t_expect_fail(format('SELECT public.reading_runner_complete(%L, %L, public.t_result(%L, 20, 0, 0, 9, 4))', :'TOKEN', :'ja', :'va'), 'Zoom image key outside');
SELECT public.t_check((SELECT count(*) FROM public.reading_pages WHERE version_id = :'va') = 0, 'nothing written by a refused list');

-- 2. a large book is written whole, in order, with blank and no-zoom pages as sent
SELECT public.reading_runner_complete(:'TOKEN', :'ja', public.t_result(:'va', 900))->>'pages' AS n \gset
SELECT public.t_check(:n = 900, '900 pages');
SELECT public.t_check((SELECT count(*) = 900 AND min(ord) = 1 AND max(ord) = 900 AND bool_and(ord = number) AND count(*) FILTER (WHERE blank) = 18 AND count(*) FILTER (WHERE zoom_key IS NULL AND zoom_bytes IS NULL) = 128 AND count(DISTINCT page_id) = 900 FROM public.reading_pages WHERE version_id = :'va'), 'rows as sent');
SELECT public.t_check((SELECT status = 'prepared' AND page_count = 900 AND verified_at IS NOT NULL FROM public.reading_versions WHERE id = :'va'), 'prepared and verified');

-- 3. the completion call has its own limit
SELECT public.t_check((SELECT 'statement_timeout=45s' = ANY (proconfig) FROM pg_proc WHERE proname = 'reading_runner_complete'), 'own statement limit');

-- 4. a runner that stopped responding counts as waiting, so the admin page starts a run for it
SELECT public.t_upload('dg-t188b', 'production') AS vb \gset
SELECT public.reading_runner_claim(:'TOKEN', 'r', 'production')->>'jobId' AS jb \gset
CREATE FUNCTION public.t_pending() RETURNS int LANGUAGE plpgsql AS $$
DECLARE r int;
BEGIN
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_pending_jobs();
  RESET ROLE;
  RETURN r;
END $$;
SELECT public.t_check(public.t_pending() = 0, 'a live job is not waiting');
UPDATE public.reading_jobs SET lease_until = now() - interval '1 minute' WHERE id = :'jb';
SELECT public.t_check(public.t_pending() = 1, 'a dead job is waiting');
UPDATE public.reading_jobs SET status = 'succeeded' WHERE id = :'jb';
DO $$ BEGIN RAISE NOTICE 'PASS stage 188 large book, same refusals, own limit, dead runner counted'; END $$;
