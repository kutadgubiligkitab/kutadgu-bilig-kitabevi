-- Undo Stage 201. Removes the counting function and the collected counts. Safe to run twice.
-- The website server simply stops counting; no page is affected.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.csp_report_add(text, text, text);
DROP TABLE IF EXISTS private.csp_reports;

COMMIT;
