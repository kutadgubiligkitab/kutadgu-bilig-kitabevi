-- Removes Stage 191. An app that cannot read the table opens as usual.
begin;
drop table if exists public.app_min_version;
commit;
