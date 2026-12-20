-- Removes only the Stage 151 bulk price batch objects (functions, then tables).
-- books, book_price_history, orders and members are not touched. Per-book history
-- rows written by these batches stay in book_price_history.

begin;

drop function if exists public.undo_book_price_batch(uuid);
drop function if exists public.apply_book_price_batch(uuid, jsonb, jsonb);
drop function if exists public.book_price_batch_new_cents(bigint, text, bigint, bigint);
drop table if exists public.book_price_batch_items;
drop table if exists public.book_price_batches;

commit;
