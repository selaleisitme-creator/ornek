begin;

-- Keep one visibility setting on the source and give existing sources stable links.
insert into public.appointment_referral_links (referral_source_id, code)
select s.id, 'kaynak-' || s.id
from public.referral_sources s
where s.active
on conflict (referral_source_id) do nothing;

create or replace function public.add_appointment_referral_source(source_name text, requested_code text, source_icon text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  source_key bigint;
  clean_name text := btrim(source_name);
begin
  if not (public.is_active_staff() and public.is_active_admin()) then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  if clean_name is null or length(clean_name) not between 1 and 40 then
    raise exception 'Invalid referral source name' using errcode = '22023';
  end if;

  insert into public.referral_sources (name, icon_path, sort_order)
  values (clean_name, source_icon, (select coalesce(max(sort_order), 0) + 1 from public.referral_sources))
  on conflict (lower(btrim(name))) do update
    set name = excluded.name, icon_path = excluded.icon_path, active = true, visible = true
    where not referral_sources.active
  returning id into source_key;

  if source_key is null then
    raise exception 'Source already active' using errcode = 'P0001';
  end if;

  insert into public.appointment_referral_links (referral_source_id, code)
  values (source_key, requested_code)
  on conflict (referral_source_id) do nothing;

  return source_key;
end;
$$;

revoke all on function public.add_appointment_referral_source(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.add_appointment_referral_source(text, text, text) to authenticated;

create or replace function public.home_appointment_referral_counts()
returns table (
  source_id bigint, clicks bigint, unique_visitors bigint, requests bigint,
  approved bigint, attended bigint, no_show bigint, waiting bigint, cancelled bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with access as (
    select public.is_active_staff() as allowed
  ), visits as (
    select referral_source_id, count(*) as clicks, count(distinct visitor_id) as unique_visitors
    from public.appointment_referral_visits
    where (select allowed from access)
    group by referral_source_id
  ), outcomes as (
    select r.referral_source_id, r.status as request_status,
           coalesce(a.status, case r.status when 'new' then 'waiting' when 'rejected' then 'cancelled' end) as outcome
    from public.appointment_requests r
    left join public.appointments a on a.request_id = r.id
    where r.referral_source_id is not null and (select allowed from access)
  ), requests as (
    select referral_source_id, count(*) as total,
           count(*) filter (where request_status = 'converted') as approved,
           count(*) filter (where outcome = 'attended') as attended,
           count(*) filter (where outcome = 'no_show') as no_show,
           count(*) filter (where outcome = 'waiting') as waiting,
           count(*) filter (where outcome = 'cancelled') as cancelled
    from outcomes
    group by referral_source_id
  )
  select l.referral_source_id, coalesce(v.clicks, 0), coalesce(v.unique_visitors, 0), coalesce(r.total, 0),
         coalesce(r.approved, 0), coalesce(r.attended, 0), coalesce(r.no_show, 0),
         coalesce(r.waiting, 0), coalesce(r.cancelled, 0)
  from public.appointment_referral_links l
  left join visits v using (referral_source_id)
  left join requests r using (referral_source_id)
  where (select allowed from access);
$$;

-- Keep first-appointment reporting and use the link source whenever the request supplied one.
create or replace function public.home_referral_counts()
returns table (source_id bigint, total integer, attended integer, no_show integer, waiting integer)
language sql
stable
security invoker
set search_path = ''
as $$
  with firsts as (
    select distinct on (a.patient_id) a.patient_id, a.status,
           coalesce(r.referral_source_id, a.referral_source_id) as referral_source_id
    from public.appointments a
    left join public.appointment_requests r on r.id = a.request_id
    where a.status <> 'cancelled'
    order by a.patient_id, a.starts_at, a.id
  )
  select coalesce(f.referral_source_id, p.referral_source_id),
         count(*)::integer,
         (count(*) filter (where f.status = 'attended'))::integer,
         (count(*) filter (where f.status = 'no_show'))::integer,
         (count(*) filter (where f.status = 'waiting'))::integer
  from firsts f
  join public.patients p on p.id = f.patient_id
  where coalesce(f.referral_source_id, p.referral_source_id) is not null
  group by 1;
$$;

commit;
