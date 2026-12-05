-- Stage 145: compact "existing books" list for the reading admin. ADDITIVE; touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
--  * reading_admin_books(): every reading edition in the same one-line progress shape as reading_admin_queue (newest first).
--  * reading_admin_show(): the single "show" action. Records the rights confirmation when it is still missing (confirming admin + time only; nothing invented)
--    and publishes the edition's version through _reading_publish_core: a hidden edition returns to its published version, an unpublished one publishes its newest
--    prepared + verified version. No upload, no new version, no new job. Audience is untouched.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public.reading_admin_submit(text,bigint,text,text,text,boolean,boolean,uuid)') IS NULL THEN RAISE EXCEPTION 'Stage 145 requires Stage 144'; END IF;
  IF to_regprocedure('public.reading_admin_books(integer)') IS NOT NULL THEN RAISE EXCEPTION 'Stage 145 is already applied'; END IF;
END $pre$;

CREATE FUNCTION public.reading_admin_books(p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(public._reading_progress_json(x.id) ORDER BY x.updated_at DESC)
                   FROM (SELECT id, updated_at FROM public.reading_editions ORDER BY updated_at DESC LIMIT greatest(1, least(coalesce(p_limit, 200), 500))) x), '[]'::jsonb);
END
$$;

CREATE FUNCTION public.reading_admin_show(p_edition_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; e public.reading_editions; perm public.reading_permissions; v public.reading_versions;
BEGIN
  actor := public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.status = 'hidden' AND e.published_version_id IS NOT NULL THEN
    SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id;
  ELSE
    SELECT * INTO v FROM public.reading_versions WHERE edition_id = e.id AND status <> 'discarded' ORDER BY seq DESC LIMIT 1;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'This edition has no uploaded PDF yet' USING errcode = '55006'; END IF;
  IF v.status <> 'prepared' OR v.verified_at IS NULL THEN RAISE EXCEPTION 'Only a completely prepared and verified version can be shown' USING errcode = '55006'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id FOR UPDATE;
  IF NOT FOUND OR perm.confirmed_at IS NULL THEN
    IF NOT coalesce(p_confirm, false) THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
    INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at, updated_at) VALUES (e.id, actor, now(), now())
    ON CONFLICT (edition_id) DO UPDATE SET confirmed_by = actor, confirmed_at = now(), updated_at = now();
    PERFORM public._reading_event(e.id, NULL, 'permission_confirmed', jsonb_build_object('via', 'show'));
  END IF;
  PERFORM public._reading_publish_core(e.id, v.id);
  RETURN public._reading_progress_json(e.id);
END
$$;

REVOKE ALL ON FUNCTION public.reading_admin_books(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_show(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_books(integer), public.reading_admin_show(uuid, boolean) TO authenticated;
COMMIT;
