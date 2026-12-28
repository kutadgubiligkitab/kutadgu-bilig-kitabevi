-- Closes the temporary Stage 192 backfill door. Run right after the backfill.
begin;
drop function if exists public.backfill_cover_meta(text, jsonb);
drop table if exists public.cover_meta_backfill_token;
commit;
