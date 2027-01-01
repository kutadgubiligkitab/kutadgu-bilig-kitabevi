-- Undo of Stage 198. Run only while the website server that is live records with the public key, or after Stage 199's undo
-- and a server rollback: otherwise reader views stop being counted.
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE EXECUTE ON FUNCTION public.reading_record_view(text, text) FROM service_role;
COMMIT;
