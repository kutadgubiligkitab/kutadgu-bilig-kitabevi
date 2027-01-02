-- Stage 207: searching in the admin member list works again.
--
-- The live function admin_member_directory_page (applied as migration stage124_member_last_visit) has every backslash
-- written twice, unlike STAGE124_MEMBER_LAST_VISIT.sql. PostgreSQL then refuses the two-character escape string
-- (22025, invalid escape string), so every search that is not empty fails.
--
-- The search now uses the single character ! as its LIKE escape. In the searched text !, % and _ are escaped, and a
-- backslash is an ordinary character. This file has no backslash anywhere, so a tool that doubles backslashes cannot
-- change it. Only the six search lines differ from Stage 124; the admin check, the two-step sign-in (aal2) check,
-- SECURITY DEFINER, the fixed search_path and the grants are the same. No table and no row is changed.
--
-- Apply once in the Supabase SQL Editor. No website or Worker deploy is needed.
-- Rollback: STAGE207_MEMBER_SEARCH_ESCAPE_ROLLBACK.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if the function is not one this file was written against, so a newer change is never overwritten.
-- Accepted: the live one (backslashes doubled), Stage 124 as written, and this file run again.
DO $guard$
DECLARE found text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO found FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_member_directory_page(text,text,text,integer)');
  IF found IS NULL OR found NOT IN (
      '855ffae7792cfbe17b0c3a7fbe6c8362',
      '25bd728300f8e16eace759545adfd8b3',
      '33df99ceb4b870b0ff9fa9984a519e0c') THEN
    RAISE EXCEPTION 'STAGE207: admin_member_directory_page is not as expected; stop and compare first';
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
  v_like := '%' || replace(replace(replace(v_query, '!', '!!'), '%', '!%'), '_', '!_') || '%';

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
        or coalesce(p.full_name, '') ilike v_like escape '!'
        or coalesce(p.email, '') ilike v_like escape '!'
        or coalesce(p.phone, '') ilike v_like escape '!'
        or coalesce(p.country, '') ilike v_like escape '!'
        or coalesce(p.city, '') ilike v_like escape '!'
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

-- Stop, and change nothing, if the stored function is not exactly the text above.
DO $check$
DECLARE found text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO found FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.admin_member_directory_page(text,text,text,integer)');
  IF found IS NULL OR found NOT IN ('33df99ceb4b870b0ff9fa9984a519e0c') THEN
    RAISE EXCEPTION 'STAGE207: the function was not stored as written; nothing was changed';
  END IF;
END
$check$;

COMMIT;
