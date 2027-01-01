-- Stage 199: only the website server records reader views. Step 2 of 2.
--
-- Run only after Stage 198 and after the website server that records with its own key is live.
-- Running Stage 149 again would open it again: run this one again after it.
-- Safe to run twice. Undo: STAGE199_READER_COUNT_CLOSE_ROLLBACK.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF NOT has_function_privilege('service_role', 'public.reading_record_view(text,text)', 'execute') THEN
    RAISE EXCEPTION 'Stage 199: run Stage 198 first';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.reading_record_view(text, text) FROM public, anon, authenticated;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.reading_record_view(text,text)', 'execute')
     OR has_function_privilege('authenticated', 'public.reading_record_view(text,text)', 'execute')
     OR NOT has_function_privilege('service_role', 'public.reading_record_view(text,text)', 'execute') THEN
    RAISE EXCEPTION 'Stage 199: the rights are not as expected';
  END IF;
END
$$;

COMMIT;
