-- Undo of Stage 199: the public key may record reader views again, as before.
BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT EXECUTE ON FUNCTION public.reading_record_view(text, text) TO anon, authenticated;
COMMIT;
