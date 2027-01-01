-- Stage 201: keep a small daily count of what the website's browser security policy blocked or would block.
-- Kept per day: the kind of rule, the outside address without its path, and the page without query or id.
-- No reader details. At most 200 different lines a day, and 30 days of history.
--
-- Safe to run twice. Undo: STAGE201_CSP_REPORTS_ROLLBACK.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS private.csp_reports (
  day date NOT NULL,
  directive text NOT NULL CHECK (char_length(directive) <= 20),
  blocked text NOT NULL CHECK (char_length(blocked) <= 100),
  page text NOT NULL CHECK (char_length(page) <= 80),
  hits integer NOT NULL DEFAULT 1,
  PRIMARY KEY (day, directive, blocked, page)
);
ALTER TABLE private.csp_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.csp_reports FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.csp_report_add(p_directive text, p_blocked text, p_page text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'utc')::date;
BEGIN
  IF coalesce(p_directive, '') = '' OR coalesce(p_blocked, '') = '' OR coalesce(p_page, '') = ''
     OR char_length(p_directive) > 20 OR char_length(p_blocked) > 100 OR char_length(p_page) > 80 THEN
    RETURN;
  END IF;
  UPDATE private.csp_reports SET hits = least(hits + 1, 1000000)
   WHERE day = v_day AND directive = p_directive AND blocked = p_blocked AND page = p_page;
  IF FOUND THEN
    RETURN;
  END IF;
  DELETE FROM private.csp_reports WHERE day < v_day - 30;
  IF (SELECT count(*) FROM private.csp_reports WHERE day = v_day) >= 200 THEN
    RETURN;
  END IF;
  INSERT INTO private.csp_reports (day, directive, blocked, page) VALUES (v_day, p_directive, p_blocked, p_page)
  ON CONFLICT (day, directive, blocked, page) DO UPDATE SET hits = least(private.csp_reports.hits + 1, 1000000);
END
$$;
REVOKE ALL ON FUNCTION public.csp_report_add(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.csp_report_add(text, text, text) TO service_role;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.csp_report_add(text,text,text)', 'execute')
     OR has_function_privilege('authenticated', 'public.csp_report_add(text,text,text)', 'execute')
     OR NOT has_function_privilege('service_role', 'public.csp_report_add(text,text,text)', 'execute') THEN
    RAISE EXCEPTION 'Stage 201: wrong rights on csp_report_add';
  END IF;
  IF has_table_privilege('anon', 'private.csp_reports', 'select')
     OR has_table_privilege('authenticated', 'private.csp_reports', 'select') THEN
    RAISE EXCEPTION 'Stage 201: the report table is readable by the public roles';
  END IF;
END
$$;

COMMIT;
