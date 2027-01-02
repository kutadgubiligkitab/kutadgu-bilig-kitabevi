-- Rollback for Stage 207. It puts admin_member_directory_page back exactly as it was live before Stage 207, with the
-- doubled backslashes. THAT BRINGS THE FAULT BACK: every search in the admin member list fails again. Use it only if
-- Stage 207 itself causes a worse problem.
-- Apply in the Supabase SQL Editor. If the text is changed on the way (backslashes doubled once more), the last check
-- stops the file and nothing is changed.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if the function has been changed since Stage 207, so that a newer change is never removed.
DO $guard$
DECLARE found text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO found FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_member_directory_page(text,text,text,integer)');
  IF found IS NULL OR found NOT IN (
      '33df99ceb4b870b0ff9fa9984a519e0c',
      '855ffae7792cfbe17b0c3a7fbe6c8362') THEN
    RAISE EXCEPTION 'STAGE207 rollback: admin_member_directory_page is not as Stage 207 left it; stop and compare first';
  END IF;
END
$guard$;

create or replace function public.admin_member_directory_page(
  p_query text,
  p_status text,
  p_cart text,
  p_page integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text;
  v_like text;
  v_status text;
  v_cart text;
  v_page integer;
  v_offset integer;
  v_result jsonb;
begin
  if coalesce(public.is_kutadgu_admin(), false) is not true
     or (select auth.jwt()->>'aal') is distinct from 'aal2' then
    raise exception 'Admin permission required' using errcode = '42501';
  end if;
  v_status := coalesce(p_status, '');
  v_cart := coalesce(p_cart, '');
  if v_status not in ('all', 'active', 'suspended') or v_cart not in ('all', 'with_items') then
    raise exception 'Invalid member filter' using errcode = '22023';
  end if;
  v_page := least(greatest(coalesce(p_page, 0), 0), 100000);
  v_offset := v_page * 20;
  v_query := left(btrim(coalesce(p_query, '')), 80);
  v_like := '%' || replace(replace(replace(v_query, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%';

  with filtered as (
    select p.id
    from public.profiles p
    where p.id is distinct from auth.uid()
      and (
        v_status = 'all'
        or (v_status = 'suspended' and p.status = 'suspended')
        or (v_status = 'active' and p.status is distinct from 'suspended')
      )
      and (
        v_cart = 'all'
        or exists (
          select 1 from public.member_cart_items c where c.user_id = p.id
        )
      )
      and (
        v_query = ''
        or coalesce(p.full_name, '') ilike v_like escape '\\'
        or coalesce(p.email, '') ilike v_like escape '\\'
        or coalesce(p.phone, '') ilike v_like escape '\\'
        or coalesce(p.country, '') ilike v_like escape '\\'
        or coalesce(p.city, '') ilike v_like escape '\\'
      )
  ),
  page_ids as (
    select p.id
    from public.profiles p
    join filtered f on f.id = p.id
    order by p.created_at desc nulls last, p.id desc
    offset v_offset
    limit 20
  ),
  page_rows as (
    select
      p.id,
      p.full_name,
      p.email,
      p.phone,
      p.country,
      p.city,
      p.status,
      p.created_at,
      p.last_login_at,
      p.last_seen_at,
      p.visit_count,
      p.last_page,
      case
        when lv.observed_at is not null and (p.last_seen_at is null or lv.observed_at >= p.last_seen_at)
        then lv.country
        else null
      end as last_visit_country,
      case
        when lv.observed_at is not null and (p.last_seen_at is null or lv.observed_at >= p.last_seen_at)
        then lv.observed_at
        else null
      end as last_visit_observed_at,
      coalesce(s.order_count, 0)::integer as order_count,
      coalesce(s.order_total, 0)::numeric as order_total
    from page_ids i
    join public.profiles p on p.id = i.id
    left join public.member_last_visit lv on lv.user_id = p.id
    left join lateral (
      select count(*)::integer as order_count,
             coalesce(sum(o.total), 0)::numeric as order_total
      from public.orders o
      where o.user_id = p.id
        and lower(btrim(o.status)) in ('confirmed', 'processing', 'shipped', 'completed')
    ) s on true
  ),
  directory_stats as (
    select
      (select count(*)::integer from public.profiles p where p.id is distinct from auth.uid()) as members,
      (select coalesce(sum(p.visit_count), 0)::bigint from public.profiles p where p.id is distinct from auth.uid()) as visits,
      (select count(*)::integer
         from public.orders o
         where o.user_id is distinct from auth.uid()
           and exists (select 1 from public.profiles p where p.id = o.user_id)
           and lower(btrim(o.status)) in ('confirmed', 'processing', 'shipped', 'completed')) as orders,
      (select coalesce(sum(o.total), 0)::numeric
         from public.orders o
         where o.user_id is distinct from auth.uid()
           and exists (select 1 from public.profiles p where p.id = o.user_id)
           and lower(btrim(o.status)) in ('confirmed', 'processing', 'shipped', 'completed')) as revenue
  )
  select jsonb_build_object(
    'total', (select count(*)::integer from filtered),
    'page', v_page,
    'page_size', 20,
    'rows', coalesce((
      select jsonb_agg(to_jsonb(page_rows) order by page_rows.created_at desc nulls last, page_rows.id desc)
      from page_rows
    ), '[]'::jsonb),
    'stats', (
      select jsonb_build_object(
        'members', members,
        'visits', visits,
        'orders', orders,
        'revenue', revenue
      )
      from directory_stats
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.admin_member_directory_page(text, text, text, integer) from public, anon;
grant execute on function public.admin_member_directory_page(text, text, text, integer) to authenticated;

DO $check$
DECLARE found text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO found FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_member_directory_page(text,text,text,integer)');
  IF found IS NULL OR found NOT IN ('855ffae7792cfbe17b0c3a7fbe6c8362') THEN
    RAISE EXCEPTION 'STAGE207 rollback: the function was not stored as written; nothing was changed';
  END IF;
END
$check$;

COMMIT;
