-- Removes Stage 192. The website and the app then show every cover as before.
-- Drops only what Stage 192 added; the book data itself is untouched.
begin;
drop trigger if exists books_touch_updated_at on public.books;
create trigger books_touch_updated_at before update on public.books
  for each row execute function public.touch_updated_at();
drop trigger if exists books_fill_cover_meta on public.books;
drop function if exists public.books_fill_cover_meta();
drop function if exists public.get_cover_meta(text[]);
drop function if exists public.save_cover_meta(text, jsonb);
drop function if exists public.cover_meta_clean(jsonb);
drop table if exists public.cover_image_meta;
alter table public.books drop column if exists cover_meta;
commit;
