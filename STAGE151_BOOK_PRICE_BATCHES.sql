-- ============================================================================
-- Kutadgu Bilig — Stage 151: bulk price batches with one-tap undo
-- MANUAL / REVIEWED APPLY ONLY. Do not run from CI or the browser.
-- Additive only: two new tables and two new functions.
-- Does NOT touch public.books columns, book_price_history, orders, payments,
-- members, original_price, or is_kutadgu_admin().
-- ============================================================================
--
-- apply_book_price_batch(): changes many selling prices in ONE transaction
--   (all or nothing), checks that every book still has the price the admin saw
--   in the preview, recomputes every new price from the rule in whole kuruş
--   (nearest kuruş, half up) and refuses zero or negative prices. A repeated
--   request id changes nothing and returns the first result.
-- undo_book_price_batch(): puts back the old price of every book of a batch
--   that is still at the batch's new price; books changed since are skipped and
--   listed. The existing trigger writes per-book history for both actions
--   (change_kind price_change / rollback).
-- Both require Admin + AAL2, like rollback_book_price().
-- ============================================================================

begin;

create table if not exists public.book_price_batches (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  created_at timestamptz not null default now(),
  created_by uuid,
  rule jsonb not null,
  rule_text text,
  book_count integer not null check (book_count > 0),
  status text not null default 'applied' check (status in ('applied', 'undone')),
  undone_at timestamptz,
  undone_by uuid,
  undo_skipped integer not null default 0
);

create table if not exists public.book_price_batch_items (
  batch_id uuid not null references public.book_price_batches(id) on delete cascade,
  book_id bigint not null references public.books(id) on delete cascade,
  old_price numeric(12,2) not null check (old_price > 0),
  new_price numeric(12,2) not null check (new_price > 0),
  primary key (batch_id, book_id)
);

create index if not exists book_price_batches_created_idx
  on public.book_price_batches (created_at desc);
create index if not exists book_price_batch_items_book_idx
  on public.book_price_batch_items (book_id);

alter table public.book_price_batches enable row level security;
alter table public.book_price_batch_items enable row level security;

revoke all on table public.book_price_batches from public, anon, authenticated;
revoke all on table public.book_price_batch_items from public, anon, authenticated;
grant select on table public.book_price_batches to authenticated;
grant select on table public.book_price_batch_items to authenticated;

drop policy if exists "admin aal2 can read price batches" on public.book_price_batches;
create policy "admin aal2 can read price batches"
  on public.book_price_batches for select to authenticated
  using (public.is_kutadgu_admin() and (select auth.jwt()->>'aal') = 'aal2');

drop policy if exists "admin aal2 can read price batch items" on public.book_price_batch_items;
create policy "admin aal2 can read price batch items"
  on public.book_price_batch_items for select to authenticated
  using (public.is_kutadgu_admin() and (select auth.jwt()->>'aal') = 'aal2');

-- Rule shape: {"direction":"up"|"down","percent":number(0..1000, 2 decimals),"fixed":number(>=0, 2 decimals),"text":"..."}
-- new_cents = round_half_up(old_cents * (100 +/- percent) / 100 +/- fixed_cents)
create or replace function public.book_price_batch_new_cents(
  p_old_cents bigint, p_direction text, p_percent_bp bigint, p_fixed_cents bigint
) returns bigint
language sql
immutable
as $$
  select case when p_direction = 'up'
    then (p_old_cents * (10000 + p_percent_bp) + p_fixed_cents * 10000 + 5000) / 10000
    else (p_old_cents * (10000 - p_percent_bp) - p_fixed_cents * 10000 + 5000) / 10000
  end
$$;

create or replace function public.apply_book_price_batch(
  p_request_id uuid,
  p_rule jsonb,
  p_items jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_direction text;
  v_percent numeric;
  v_fixed numeric;
  v_percent_bp bigint;
  v_fixed_cents bigint;
  v_existing public.book_price_batches%rowtype;
  v_batch_id uuid;
  v_count integer;
  v_bad bigint[];
  v_ids bigint[];
begin
  if coalesce(public.is_kutadgu_admin(), false) is not true
     or (select auth.jwt()->>'aal') is distinct from 'aal2' then
    raise exception 'Admin permission required' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'REQUEST_ID_REQUIRED' using errcode = '22023';
  end if;

  select * into v_existing from public.book_price_batches where request_id = p_request_id;
  if found then
    return jsonb_build_object('batch_id', v_existing.id, 'book_count', v_existing.book_count, 'duplicate', true);
  end if;

  if p_rule is null or jsonb_typeof(p_rule) <> 'object'
     or p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  v_direction := p_rule->>'direction';
  if v_direction not in ('up', 'down') then
    raise exception 'INVALID_RULE' using errcode = '22023';
  end if;
  v_percent := coalesce(nullif(p_rule->>'percent', ''), '0')::numeric;
  v_fixed := coalesce(nullif(p_rule->>'fixed', ''), '0')::numeric;
  if v_percent < 0 or v_percent > 1000 or v_fixed < 0 or v_fixed > 1000000
     or v_percent <> round(v_percent, 2) or v_fixed <> round(v_fixed, 2)
     or (v_percent = 0 and v_fixed = 0) then
    raise exception 'INVALID_RULE' using errcode = '22023';
  end if;
  v_percent_bp := round(v_percent * 100)::bigint;
  v_fixed_cents := round(v_fixed * 100)::bigint;

  v_count := jsonb_array_length(p_items);
  if v_count < 1 or v_count > 5000 then
    raise exception 'INVALID_ITEMS' using errcode = '22023';
  end if;

  drop table if exists pg_temp._pb_items;
  create temporary table _pb_items on commit drop as
    select (e->>'book_id')::bigint as book_id,
           (e->>'old_price')::numeric(12,2) as old_price,
           (e->>'new_price')::numeric(12,2) as new_price
    from jsonb_array_elements(p_items) e;

  if (select count(distinct book_id) from _pb_items) <> v_count
     or exists (select 1 from _pb_items where book_id is null or old_price is null or new_price is null) then
    raise exception 'INVALID_ITEMS' using errcode = '22023';
  end if;

  -- Zero or negative results block the whole batch.
  select array_agg(book_id order by book_id) into v_bad from _pb_items where new_price <= 0 or old_price <= 0;
  if v_bad is not null then
    raise exception 'NON_POSITIVE_PRICE:%', array_to_string(v_bad, ',') using errcode = '22023';
  end if;

  -- Every new price must be exactly what the rule gives for the old price.
  select array_agg(book_id order by book_id) into v_bad from _pb_items
   where (new_price * 100)::bigint is distinct from
         public.book_price_batch_new_cents((old_price * 100)::bigint, v_direction, v_percent_bp, v_fixed_cents);
  if v_bad is not null then
    raise exception 'RULE_MISMATCH:%', array_to_string(v_bad, ',') using errcode = '22023';
  end if;

  -- Lock the books, then check each still has the price the admin saw.
  perform 1 from public.books b join _pb_items i on i.book_id = b.id order by b.id for update of b;
  select array_agg(i.book_id order by i.book_id) into v_bad
    from _pb_items i left join public.books b on b.id = i.book_id
   where b.id is null or b.price is distinct from i.old_price;
  if v_bad is not null then
    raise exception 'PRICE_CHANGED:%', array_to_string(v_bad, ',') using errcode = '40001';
  end if;

  insert into public.book_price_batches (request_id, created_by, rule, rule_text, book_count)
  values (p_request_id, auth.uid(), p_rule, left(coalesce(p_rule->>'text', ''), 300), v_count)
  returning id into v_batch_id;

  insert into public.book_price_batch_items (batch_id, book_id, old_price, new_price)
  select v_batch_id, book_id, old_price, new_price from _pb_items;

  perform set_config('kutadgu.price_change_kind', 'price_change', true);
  update public.books b set price = i.new_price
    from _pb_items i where b.id = i.book_id;

  return jsonb_build_object('batch_id', v_batch_id, 'book_count', v_count, 'duplicate', false);
end;
$$;

create or replace function public.undo_book_price_batch(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.book_price_batches%rowtype;
  v_restored integer;
  v_skipped bigint[];
begin
  if coalesce(public.is_kutadgu_admin(), false) is not true
     or (select auth.jwt()->>'aal') is distinct from 'aal2' then
    raise exception 'Admin permission required' using errcode = '42501';
  end if;
  select * into v_batch from public.book_price_batches where id = p_batch_id for update;
  if not found then
    raise exception 'BATCH_NOT_FOUND' using errcode = '22023';
  end if;
  if v_batch.status <> 'applied' then
    raise exception 'ALREADY_UNDONE' using errcode = '22023';
  end if;

  perform 1 from public.books b join public.book_price_batch_items i on i.book_id = b.id
   where i.batch_id = p_batch_id order by b.id for update of b;

  select array_agg(i.book_id order by i.book_id) into v_skipped
    from public.book_price_batch_items i left join public.books b on b.id = i.book_id
   where i.batch_id = p_batch_id and (b.id is null or b.price is distinct from i.new_price);

  perform set_config('kutadgu.price_change_kind', 'rollback', true);
  update public.books b set price = i.old_price
    from public.book_price_batch_items i
   where i.batch_id = p_batch_id and b.id = i.book_id and b.price is not distinct from i.new_price;
  get diagnostics v_restored = row_count;

  if v_restored = 0 then
    raise exception 'NOTHING_RESTORABLE' using errcode = '22023';
  end if;

  update public.book_price_batches
     set status = 'undone', undone_at = now(), undone_by = auth.uid(),
         undo_skipped = coalesce(array_length(v_skipped, 1), 0)
   where id = p_batch_id;

  return jsonb_build_object('batch_id', p_batch_id, 'restored', v_restored,
                            'skipped', coalesce(to_jsonb(v_skipped), '[]'::jsonb));
end;
$$;

revoke all on function public.apply_book_price_batch(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.undo_book_price_batch(uuid) from public, anon;
grant execute on function public.apply_book_price_batch(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.undo_book_price_batch(uuid) to authenticated;

commit;
