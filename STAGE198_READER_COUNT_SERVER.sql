-- Stage 198: the website server may record a reader view with its own key. Step 1 of 2; it takes nothing away.
--
-- Then deploy the website server that records with its own key, check that counts arrive, and only then run Stage 199.
-- Safe to run twice. Undo: STAGE198_READER_COUNT_SERVER_ROLLBACK.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.reading_record_view(text, text) TO service_role;

DO $$
BEGIN
  IF NOT has_function_privilege('service_role', 'public.reading_record_view(text,text)', 'execute') THEN
    RAISE EXCEPTION 'Stage 198: the server role still cannot record a view';
  END IF;
  IF NOT has_function_privilege('anon', 'public.reading_record_view(text,text)', 'execute') THEN
    RAISE EXCEPTION 'Stage 198: the public role cannot record a view (has Stage 199 already run?)';
  END IF;
END
$$;

COMMIT;
