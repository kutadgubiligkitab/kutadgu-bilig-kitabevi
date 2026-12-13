-- Stage 148: admin publish and delete for free-reading editions. ADDITIVE on top of Stages 141-147; touches only reading_* objects.
-- MANUAL REVIEW/APPLY ONLY. This file is NOT applied to any database by the code change that adds it.
--  * reading_admin_change_audience(edition, audience): moves an edition between 'preview' and 'public' while it stays published.
--    The Stage 142 setter refuses any audience change on a published edition, so the publish flow cannot use it.
--    Public needs a published edition. Both calls need the Admin role and AAL2 (same guard as every reading_admin_* function).
--  * reading_admin_delete_preview_edition(edition): deletes a PREVIEW edition row (versions, pages, permissions cascade) and returns
--    its version ids so the Worker can remove their page files. A public edition is always refused, here and in the Worker.
-- Rollback: STAGE148_READING_ADMIN_PUBLISH_DELETE_ROLLBACK.sql

create or replace function public.reading_admin_change_audience(p_edition_id uuid, p_audience text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  IF p_audience IS NULL OR p_audience NOT IN ('preview', 'public') THEN RAISE EXCEPTION 'Unknown audience' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.audience = p_audience THEN RETURN public.reading_admin_get(e.id); END IF;
  IF p_audience = 'public' AND e.status <> 'published' THEN RAISE EXCEPTION 'Publish the edition before making it public' USING errcode = '55006'; END IF;
  UPDATE public.reading_editions SET audience = p_audience, updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, e.published_version_id, 'audience_changed', jsonb_build_object('audience', p_audience));
  RETURN public.reading_admin_get(e.id);
END
$$;

create or replace function public.reading_admin_delete_preview_edition(p_edition_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
DECLARE e public.reading_editions; ids uuid[];
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.audience <> 'preview' THEN RAISE EXCEPTION 'Only a preview edition can be deleted' USING errcode = '55006'; END IF;
  SELECT coalesce(array_agg(v.id), '{}') INTO ids FROM public.reading_versions v WHERE v.edition_id = e.id;
  DELETE FROM public.reading_editions WHERE id = e.id;
  RETURN jsonb_build_object('editionKey', e.edition_key, 'versionIds', to_jsonb(ids));
END
$$;

revoke all on function public.reading_admin_change_audience(uuid, text) from public, anon;
revoke all on function public.reading_admin_delete_preview_edition(uuid) from public, anon;
grant execute on function public.reading_admin_change_audience(uuid, text) to authenticated;
grant execute on function public.reading_admin_delete_preview_edition(uuid) to authenticated;
