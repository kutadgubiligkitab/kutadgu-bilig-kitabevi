-- Stage 192 backfill, temporary door. Apply only for the one-time fill of existing covers, then run
-- STAGE192_COVER_META_BACKFILL_CLOSE.sql. The door opens only with a token put in by hand:
--   insert into public.cover_meta_backfill_token (token_sha256, expires_at)
--   values (encode(sha256(convert_to('<long random token>', 'UTF8')), 'hex'), now() + interval '30 minutes');
-- Then: node scripts/backfill-cover-meta.js --apply   (with COVER_BACKFILL_TOKEN set to the same token)
-- Requires STAGE192_COVER_META.sql. It writes only cover_image_meta and books.cover_meta.

begin;

create table if not exists public.cover_meta_backfill_token (
  token_sha256 text primary key,
  expires_at timestamptz not null
);
alter table public.cover_meta_backfill_token enable row level security;
revoke all on public.cover_meta_backfill_token from public, anon, authenticated;

create or replace function public.backfill_cover_meta(p_token text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_urls text[];
  v_saved integer := 0;
  v_books integer := 0;
begin
  if p_token is null or not exists (
    select 1 from public.cover_meta_backfill_token t
     where t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.expires_at > now()
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'at most 500 rows' using errcode = '22023';
  end if;

  with rows as (
    select distinct on (r->>'url') r->>'url' as url, public.cover_meta_clean(r->'meta') as meta
      from jsonb_array_elements(p_rows) r
  ), saved as (
    insert into public.cover_image_meta (url, meta)
    select url, meta from rows where url is not null and meta is not null
    on conflict (url) do update set meta = excluded.meta
    returning url
  )
  select count(*), coalesce(array_agg(url), '{}') into v_saved, v_urls from saved;

  update public.books b set cover_meta = x.map
    from (
      select b2.id, jsonb_object_agg(m.url, m.meta) as map
        from public.books b2
        cross join lateral (
          select b2.image_url as url
          union
          select jsonb_array_elements_text(
            case when jsonb_typeof(b2.gallery_images) = 'array' then b2.gallery_images else '[]'::jsonb end)
        ) u
        join public.cover_image_meta m on m.url = u.url
       where b2.image_url = any (v_urls) or b2.gallery_images ?| v_urls
       group by b2.id
    ) x
   where b.id = x.id and b.cover_meta is distinct from x.map;
  get diagnostics v_books = row_count;

  return jsonb_build_object('saved', v_saved, 'books', v_books);
end
$$;
revoke all on function public.backfill_cover_meta(text, jsonb) from public;
grant execute on function public.backfill_cover_meta(text, jsonb) to anon, authenticated;

commit;
