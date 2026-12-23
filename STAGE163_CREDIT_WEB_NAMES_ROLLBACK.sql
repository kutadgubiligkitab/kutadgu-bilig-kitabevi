-- Rollback for Stage 163. MANUAL REVIEW/APPLY ONLY.
-- Run this only after the site has gone back to the previous Worker version:
-- the /author/<name> addresses stop working without these functions.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
DROP FUNCTION IF EXISTS public.find_public_credit(text, uuid);
DROP FUNCTION IF EXISTS public.find_public_credit_slugs(text[]);
DROP TRIGGER IF EXISTS catalog_identities_web_slug ON public.catalog_identities;
DROP FUNCTION IF EXISTS public.kutadgu_assign_credit_slug();
DROP FUNCTION IF EXISTS public.kutadgu_credit_slug_base(text);
ALTER TABLE public.catalog_identities DROP CONSTRAINT IF EXISTS catalog_identities_web_slug_format;
DROP INDEX IF EXISTS public.catalog_identities_web_slug_uidx;
ALTER TABLE public.catalog_identities DROP COLUMN IF EXISTS web_slug;
NOTIFY pgrst, 'reload schema';
COMMIT;
