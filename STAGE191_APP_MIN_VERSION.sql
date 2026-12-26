-- Stage 191: the smallest app build the store still runs (one row; 0 = off).
-- The app reads it and, below it, asks the reader to update from the store. Build numbers, one for each platform.
-- Everybody may read the row; only an admin with the second sign-in step may change it. No insert or delete from the app.
-- MANUAL / REVIEWED APPLY ONLY. Repeat-safe. Depends on public.is_kutadgu_admin(). Touches no other table.

begin;

create table if not exists public.app_min_version (
  id smallint primary key default 1 check (id = 1),
  ios_build integer not null default 0 check (ios_build between 0 and 1000000),
  android_build integer not null default 0 check (android_build between 0 and 1000000),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

insert into public.app_min_version (id) values (1) on conflict (id) do nothing;

alter table public.app_min_version enable row level security;

revoke all on public.app_min_version from public, anon, authenticated;
grant select on public.app_min_version to anon, authenticated;
grant update on public.app_min_version to authenticated;

drop policy if exists app_min_version_select_public on public.app_min_version;
create policy app_min_version_select_public on public.app_min_version
  for select to anon, authenticated using (id = 1);

drop policy if exists app_min_version_update_admin on public.app_min_version;
create policy app_min_version_update_admin on public.app_min_version
  for update to authenticated
  using (public.is_kutadgu_admin() and id = 1)
  with check (public.is_kutadgu_admin() and id = 1);

drop policy if exists "aal2 required to update app_min_version" on public.app_min_version;
create policy "aal2 required to update app_min_version" on public.app_min_version
  as restrictive for update to authenticated
  using ((select auth.jwt() ->> 'aal') = 'aal2')
  with check ((select auth.jwt() ->> 'aal') = 'aal2');

commit;
