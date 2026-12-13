-- Rollback for Stage 148. Removes the two admin functions only; no table or data is touched. MANUAL REVIEW/APPLY ONLY.
drop function if exists public.reading_admin_change_audience(uuid, text);
drop function if exists public.reading_admin_delete_preview_edition(uuid);
