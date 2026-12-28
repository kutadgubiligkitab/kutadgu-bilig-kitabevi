-- Stage 192: cover shape and edge colors, so a cover can fill its frame without white bands and without being cut.
-- books.cover_meta is a small JSON map, one entry per picture of the book (cover and inner pages):
--   { "<picture url>": { "w": 800, "h": 1100, "l": "#aabbcc", "r": "#...", "t": "#...", "b": "#..." } }
-- w/h are the picture's size in pixels; l/r/t/b are the average colors of its left, right, top and bottom edge strips.
-- A picture with no entry is shown as before. Because the key is the picture's own address, a replaced cover can never
-- be drawn with the old cover's colors.
--
-- The admin pages save an entry right after a picture is uploaded (save_cover_meta); a trigger copies it onto the book
-- that uses the picture, whichever screen or function saves that book.
--
-- MANUAL / REVIEWED APPLY ONLY. Repeat-safe. Depends on public.is_kutadgu_admin() and public.is_kutadgu_book_staff().
-- Adds one nullable column, one private table, three functions and one trigger. No existing value is changed or deleted.

begin;

alter table public.books add column if not exists cover_meta jsonb;

-- Entries waiting for, or already used by, a book. Private: read and written only through the functions below.
create table if not exists public.cover_image_meta (
  url text primary key,
  meta jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.cover_image_meta enable row level security;
revoke all on public.cover_image_meta from public, anon, authenticated;

-- One checked entry, or null when anything in it is not as expected.
create or replace function public.cover_meta_clean(p_meta jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select case
    when p_meta is not null and jsonb_typeof(p_meta) = 'object'
      and coalesce(p_meta->>'w', '') ~ '^[1-9][0-9]{0,4}$' and coalesce(p_meta->>'h', '') ~ '^[1-9][0-9]{0,4}$'
      and coalesce(p_meta->>'l', '') ~ '^#[0-9a-f]{6}$' and coalesce(p_meta->>'r', '') ~ '^#[0-9a-f]{6}$'
      and coalesce(p_meta->>'t', '') ~ '^#[0-9a-f]{6}$' and coalesce(p_meta->>'b', '') ~ '^#[0-9a-f]{6}$'
    then jsonb_build_object('w', (p_meta->>'w')::int, 'h', (p_meta->>'h')::int,
                            'l', p_meta->>'l', 'r', p_meta->>'r', 't', p_meta->>'t', 'b', p_meta->>'b')
  end
$$;

-- Called by the admin and staff pages after a picture upload.
create or replace function public.save_cover_meta(p_url text, p_meta jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_meta jsonb := public.cover_meta_clean(p_meta);
  v_admin boolean := public.is_kutadgu_admin();
begin
  if not (v_admin or public.is_kutadgu_book_staff()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_meta is null or p_url is null or length(p_url) > 600
     or p_url not like 'https://www.kutadgubilik.com/\_\_r2/book-covers/%' then
    return false;
  end if;
  if v_admin then
    insert into public.cover_image_meta (url, meta) values (p_url, v_meta)
    on conflict (url) do update set meta = excluded.meta;
  else
    -- staff add entries for their new uploads; they do not overwrite one that exists
    insert into public.cover_image_meta (url, meta) values (p_url, v_meta)
    on conflict (url) do nothing;
  end if;
  return true;
end
$$;
revoke all on function public.save_cover_meta(text, jsonb) from public, anon;
grant execute on function public.save_cover_meta(text, jsonb) to authenticated;

-- Keeps books.cover_meta in step with the pictures the book uses. It never stops a book from being saved.
create or replace function public.books_fill_cover_meta()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_map jsonb;
begin
  begin
    select jsonb_object_agg(u.url, coalesce(m.meta, new.cover_meta -> u.url))
      into v_map
      from (
        select new.image_url as url
        union
        select jsonb_array_elements_text(
          case when jsonb_typeof(new.gallery_images) = 'array' then new.gallery_images else '[]'::jsonb end)
      ) u
      left join public.cover_image_meta m on m.url = u.url
     where u.url is not null and coalesce(m.meta, new.cover_meta -> u.url) is not null;
    new.cover_meta := v_map;
  exception when others then
    raise warning 'cover_meta not filled: %', sqlerrm;
  end;
  return new;
end
$$;
revoke all on function public.books_fill_cover_meta() from public, anon, authenticated;

drop trigger if exists books_fill_cover_meta on public.books;
create trigger books_fill_cover_meta
  before insert or update of image_url, gallery_images on public.books
  for each row execute function public.books_fill_cover_meta();

-- Filling in cover_meta alone is not an edit of the book: updated_at stays as it was. Every other update moves it, as before.
drop trigger if exists books_touch_updated_at on public.books;
create trigger books_touch_updated_at
  before update on public.books
  for each row
  when (old.cover_meta is not distinct from new.cover_meta
        or (to_jsonb(old) - 'cover_meta') is distinct from (to_jsonb(new) - 'cover_meta'))
  execute function public.touch_updated_at();

-- What the website and the app read: the entries for the pictures on screen. Runs with the caller's own row rights.
create or replace function public.get_cover_meta(p_urls text[])
returns jsonb language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    from public.books b
    cross join lateral jsonb_each(b.cover_meta) e
   where b.cover_meta is not null
     and b.cover_meta ?| p_urls[1:200]
     and e.key = any (p_urls[1:200])
$$;
revoke all on function public.get_cover_meta(text[]) from public;
grant execute on function public.get_cover_meta(text[]) to anon, authenticated;

commit;
