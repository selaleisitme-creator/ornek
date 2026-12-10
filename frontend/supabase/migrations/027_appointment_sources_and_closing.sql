begin;

-- Keep the existing Google link code and its traffic history.
update public.referral_sources set name = 'Google Arama', active = true, visible = true
where lower(btrim(name)) = 'google'
  and not exists (select 1 from public.referral_sources where lower(btrim(name)) = 'google arama');

insert into public.appointment_referral_links (referral_source_id, code)
select id, 'kaynak-' || id from public.referral_sources where lower(btrim(name)) = 'google arama'
on conflict (referral_source_id) do nothing;

-- A website booking keeps its request's origin. Manual bookings belong to the panel channel.
create view public.appointment_reporting_sources with (security_invoker = true) as
with channels as (
  select min(id) filter (where lower(btrim(name)) = lower('Uygulama')) as panel,
         min(id) filter (where lower(btrim(name)) = lower('Web sitesi')) as website
  from public.referral_sources
)
select a.id, a.patient_id, a.starts_at, a.status, a.cancelled_at, r.customer_cancelled_at,
       coalesce(a.referral_source_id, p.referral_source_id) as recorded_source_id,
       a.request_id is not null as from_website,
       case when a.request_id is null then coalesce(c.panel, a.referral_source_id)
            else coalesce(nullif(r.referral_source_id, c.panel), c.website, a.referral_source_id)
       end as source_id
from public.appointments a
cross join channels c
join public.patients p on p.id = a.patient_id
left join public.appointment_requests r on r.id = a.request_id;

revoke all on public.appointment_reporting_sources from public, anon;
grant select on public.appointment_reporting_sources to authenticated;

create or replace function public.home_referral_counts()
returns table (source_id bigint, total integer, attended integer, no_show integer, waiting integer)
language sql
stable
security invoker
set search_path = ''
as $$
  with firsts as (
    select distinct on (a.patient_id)
           case when a.from_website then a.source_id else coalesce(a.recorded_source_id, a.source_id) end as source_id,
           a.status
    from public.appointment_reporting_sources a
    where a.status <> 'cancelled'
    order by a.patient_id, a.starts_at, a.id
  )
  select f.source_id, count(*)::integer,
         (count(*) filter (where f.status = 'attended'))::integer,
         (count(*) filter (where f.status = 'no_show'))::integer,
         (count(*) filter (where f.status = 'waiting'))::integer
  from firsts f where f.source_id is not null group by f.source_id;
$$;

create or replace function public.home_appointment_referral_activity()
returns table (source_id bigint, requests bigint, unapproved bigint, customer_cancelled bigint, staff_cancelled bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with channels as (
    select min(id) filter (where lower(btrim(name)) = lower('Uygulama')) as panel,
           min(id) filter (where lower(btrim(name)) = lower('Web sitesi')) as website
    from public.referral_sources
  ), request_counts as (
    select coalesce(nullif(r.referral_source_id, c.panel), c.website) as source,
           count(*) as requests,
           count(*) filter (where r.status = 'new' and
             ((r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') <= now()) as unapproved,
           count(*) filter (where r.customer_cancelled_at is not null) as customer_cancelled,
           count(*) filter (where r.status = 'rejected' and r.customer_cancelled_at is null) as staff_rejected
    from public.appointment_requests r cross join channels c
    group by 1
  ), staff_cancellations as (
    select a.source_id as source, count(*) as total
    from public.appointment_reporting_sources a
    where a.status = 'cancelled' and a.cancelled_at is distinct from a.customer_cancelled_at
    group by 1
  )
  select coalesce(r.source, a.source), coalesce(r.requests, 0), coalesce(r.unapproved, 0),
         coalesce(r.customer_cancelled, 0), coalesce(r.staff_rejected, 0) + coalesce(a.total, 0)
  from request_counts r full join staff_cancellations a using (source)
  where coalesce(r.source, a.source) is not null;
$$;

create function public.record_appointment_whatsapp_contact(p_appointment_id bigint)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_patient_id bigint;
  v_contacted_at timestamptz;
begin
  select patient_id into v_patient_id from public.appointments where id = p_appointment_id for update;
  if not found then raise exception 'Appointment not found' using errcode = '23503'; end if;

  select max(contacted_at) into v_contacted_at from public.patient_contacts
  where appointment_id = p_appointment_id and channel = 'whatsapp';
  if v_contacted_at is not null then return v_contacted_at; end if;

  insert into public.patient_contacts (patient_id, channel, purpose, appointment_id)
  values (v_patient_id, 'whatsapp', 'general', p_appointment_id)
  returning contacted_at into v_contacted_at;
  return v_contacted_at;
end;
$$;

revoke execute on function public.record_appointment_whatsapp_contact(bigint) from public, anon, service_role;
grant execute on function public.record_appointment_whatsapp_contact(bigint) to authenticated;

create function public.mark_clinic_no_shows(p_now timestamptz default now())
returns void
language sql
set search_path = ''
as $$
  update public.appointments a set status = 'no_show'
  where a.status = 'waiting' and a.ends_at <= p_now
    and (((a.starts_at at time zone 'Europe/Istanbul')::date + time '18:00') at time zone 'Europe/Istanbul') <= p_now;
$$;

revoke execute on function public.mark_clinic_no_shows(timestamptz) from public, anon, authenticated, service_role;

do $$
begin
  if 'pg_cron' = any (regexp_split_to_array(current_setting('shared_preload_libraries'), '\s*,\s*')) then
    create extension if not exists pg_cron;
    perform cron.schedule('clinic-appointment-no-shows', '* * * * *', 'select public.mark_clinic_no_shows()');
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
