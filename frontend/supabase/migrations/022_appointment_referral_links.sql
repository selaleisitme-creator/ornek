begin;

-- A source can have one stable booking link, independent of its display name.
create table public.appointment_referral_links (
  referral_source_id bigint primary key references public.referral_sources (id),
  code text not null unique check (code ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(code) <= 80),
  created_at timestamptz not null default now()
);

-- Existing forms and requests can continue to omit the source.
alter table public.appointment_requests
  add column referral_source_id bigint references public.appointment_referral_links (referral_source_id);

create index appointment_requests_referral_source_idx
  on public.appointment_requests (referral_source_id) where referral_source_id is not null;

-- The website reuses visit_id on retries and visitor_id on later visits from the same browser.
create table public.appointment_referral_visits (
  visit_id uuid primary key,
  referral_source_id bigint not null references public.appointment_referral_links (referral_source_id),
  visitor_id uuid not null
);

create index appointment_referral_visits_source_visitor_idx
  on public.appointment_referral_visits (referral_source_id, visitor_id);

alter table public.appointment_referral_links enable row level security;
alter table public.appointment_referral_visits enable row level security;

revoke all on public.appointment_referral_links, public.appointment_referral_visits from public, anon, authenticated, service_role;
grant select, insert on public.appointment_referral_links to authenticated;
grant select on public.appointment_referral_links to service_role;
grant select, insert on public.appointment_referral_visits to service_role;

create policy "staff read appointment referral links" on public.appointment_referral_links
  for select to authenticated using (public.is_active_staff());

create policy "admins add appointment referral links" on public.appointment_referral_links
  for insert to authenticated with check (public.is_active_staff() and public.is_active_admin());

-- Keep the existing first-appointment report. This report counts public form traffic and its outcomes.
create function public.home_appointment_referral_counts()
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
    select v.referral_source_id, count(*) as clicks, count(distinct v.visitor_id) as unique_visitors
    from public.appointment_referral_visits v
    where (select allowed from access)
    group by v.referral_source_id
  ), requests as (
    select r.referral_source_id, count(*) as total,
           count(*) filter (where r.status = 'converted') as approved,
           count(*) filter (where a.status = 'attended') as attended,
           count(*) filter (where a.status = 'no_show') as no_show,
           count(*) filter (where r.status = 'new' and a.id is null or a.status = 'waiting') as waiting,
           count(*) filter (where a.status = 'cancelled') as cancelled
    from public.appointment_requests r
    left join public.appointments a on a.request_id = r.id
    where r.referral_source_id is not null and (select allowed from access)
    group by r.referral_source_id
  )
  select l.referral_source_id, coalesce(v.clicks, 0), coalesce(v.unique_visitors, 0), coalesce(r.total, 0),
         coalesce(r.approved, 0), coalesce(r.attended, 0), coalesce(r.no_show, 0),
         coalesce(r.waiting, 0), coalesce(r.cancelled, 0)
  from public.appointment_referral_links l
  left join visits v using (referral_source_id)
  left join requests r using (referral_source_id)
  where (select allowed from access);
$$;

revoke all on function public.home_appointment_referral_counts() from public, anon, authenticated, service_role;
grant execute on function public.home_appointment_referral_counts() to authenticated;

commit;
