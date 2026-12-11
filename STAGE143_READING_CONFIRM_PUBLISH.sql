-- Stage 143: one-checkbox publishing confirmation. ADDITIVE; touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
--  1. reading_permissions: a confirmation now needs a confirming admin (confirmed_by) and time. Rights holder / basis / note are OPTIONAL
--     and are never invented: they stay NULL unless an admin typed them.
--  2. reading_admin_publish_confirmed(): records the confirmation and publishes in ONE transaction (AAL2 admin only). If publishing is refused
--     (unverified version, no title, ...) the confirmation is rolled back with it. An existing confirmation (and its holder/basis/note) is preserved.
-- reading_admin_set_permission and reading_admin_publish are unchanged.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regclass('public.reading_permissions') IS NULL THEN RAISE EXCEPTION 'Stage 143 requires Stage 141'; END IF;
  IF to_regprocedure('public.reading_admin_publish_confirmed(uuid,uuid,boolean,text,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Stage 143 is already applied'; END IF;
END $pre$;

ALTER TABLE public.reading_permissions DROP CONSTRAINT reading_permissions_confirmed_chk;
ALTER TABLE public.reading_permissions ADD CONSTRAINT reading_permissions_confirmed_chk CHECK (confirmed_at IS NULL OR confirmed_by IS NOT NULL);

CREATE FUNCTION public.reading_admin_publish_confirmed(
  p_edition_id uuid, p_version_id uuid, p_confirm boolean,
  p_rights_holder text DEFAULT NULL, p_basis text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; perm public.reading_permissions; v_holder text; v_note text;
BEGIN
  actor := public._reading_require_admin();
  PERFORM 1 FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  v_holder := nullif(btrim(coalesce(p_rights_holder, '')), '');
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = p_edition_id FOR UPDATE;
  IF FOUND AND perm.confirmed_at IS NOT NULL THEN
    -- already confirmed: keep who/when; only fill optional details that were typed now
    UPDATE public.reading_permissions SET rights_holder = coalesce(v_holder, rights_holder), basis = coalesce(p_basis, basis),
      evidence_note = coalesce(v_note, evidence_note), updated_at = now() WHERE edition_id = p_edition_id;
  ELSE
    IF NOT coalesce(p_confirm, false) THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
    INSERT INTO public.reading_permissions (edition_id, rights_holder, basis, evidence_note, confirmed_by, confirmed_at, updated_at)
    VALUES (p_edition_id, v_holder, p_basis, v_note, actor, now(), now())
    ON CONFLICT (edition_id) DO UPDATE SET rights_holder = coalesce(v_holder, public.reading_permissions.rights_holder),
      basis = coalesce(p_basis, public.reading_permissions.basis), evidence_note = coalesce(v_note, public.reading_permissions.evidence_note),
      confirmed_by = actor, confirmed_at = now(), updated_at = now();
    PERFORM public._reading_event(p_edition_id, NULL, 'permission_confirmed', jsonb_build_object('via', 'publish'));
  END IF;
  RETURN public.reading_admin_publish(p_edition_id, p_version_id);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_publish_confirmed(uuid, uuid, boolean, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_publish_confirmed(uuid, uuid, boolean, text, text, text) TO authenticated;

COMMIT;
