-- Stage 143 rollback. Confirmations recorded without a holder/basis cannot satisfy the Stage 141 constraint, so they are reset to
-- "not confirmed" (the details and the audit events stay). MANUAL REVIEW/APPLY ONLY.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DROP FUNCTION IF EXISTS public.reading_admin_publish_confirmed(uuid, uuid, boolean, text, text, text);
UPDATE public.reading_permissions SET confirmed_at = NULL, confirmed_by = NULL, updated_at = now()
 WHERE confirmed_at IS NOT NULL AND (basis IS NULL OR nullif(btrim(rights_holder), '') IS NULL);
ALTER TABLE public.reading_permissions DROP CONSTRAINT reading_permissions_confirmed_chk;
ALTER TABLE public.reading_permissions ADD CONSTRAINT reading_permissions_confirmed_chk CHECK (confirmed_at IS NULL OR (basis IS NOT NULL AND nullif(btrim(rights_holder), '') IS NOT NULL));
COMMIT;
