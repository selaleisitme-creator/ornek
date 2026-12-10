begin;

alter table public.appointment_requests
  add column cancellation_token_hash text,
  add column customer_cancelled_at timestamptz;

create unique index appointment_requests_cancellation_token_idx
  on public.appointment_requests (cancellation_token_hash)
  where cancellation_token_hash is not null;

drop index if exists public.appointment_requests_slot_unique;
create unique index appointment_requests_slot_unique
  on public.appointment_requests (appointment_date, appointment_time)
  where status <> 'rejected' and customer_cancelled_at is null;

create view public.appointment_request_queue with (security_invoker = true) as
  select id, full_name, phone, email, appointment_date, appointment_time, status, customer_cancelled_at,
         (appointment_date + appointment_time::time) at time zone 'Europe/Istanbul' as requested_at
  from public.appointment_requests;

revoke all on public.appointment_request_queue from public, anon;
grant select on public.appointment_request_queue to authenticated;

-- An approval racing with expiry rolls back the entire conversion.
create function public.check_appointment_request_expiry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if ((old.appointment_date + old.appointment_time::time) at time zone 'Europe/Istanbul') <= clock_timestamp() then
    raise exception 'appointment_request_expired' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger appointment_request_expiry
before update of status on public.appointment_requests
for each row when (old.status = 'new' and new.status = 'converted')
execute function public.check_appointment_request_expiry();

-- Keep cancellation and conversion serialized on the request, then lock its appointment.
create function public.cancel_website_appointment(p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  request public.appointment_requests%rowtype;
  booking public.appointments%rowtype;
  v_cancelled_at timestamptz;
begin
  select * into request from public.appointment_requests
  where cancellation_token_hash = p_token_hash for update;
  if not found then return false; end if;
  if request.customer_cancelled_at is not null then return true; end if;

  if request.status = 'new' then
    if ((request.appointment_date + request.appointment_time::time) at time zone 'Europe/Istanbul') <= clock_timestamp() then
      return false;
    end if;
    update public.appointment_requests set status = 'rejected', customer_cancelled_at = clock_timestamp()
      where id = request.id;
  elsif request.status = 'converted' then
    select * into booking from public.appointments where request_id = request.id for update;
    if not found or booking.status <> 'waiting' or booking.starts_at <= clock_timestamp() then return false; end if;
    v_cancelled_at := clock_timestamp();
    update public.appointments a set status = 'cancelled', cancelled_at = v_cancelled_at
      where a.id = booking.id;
    update public.appointment_requests set customer_cancelled_at = v_cancelled_at where id = request.id;
  else
    return false;
  end if;
  return true;
end;
$$;

revoke execute on function public.cancel_website_appointment(text) from public, anon, authenticated;
grant execute on function public.cancel_website_appointment(text) to service_role;

create function public.home_appointment_referral_activity()
returns table (source_id bigint, requests bigint, unapproved bigint, customer_cancelled bigint, staff_cancelled bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with access as (select public.is_active_staff() as allowed),
  website as (
    select id from public.referral_sources where lower(btrim(name)) = lower('Web sitesi') order by id limit 1
  ), request_counts as (
    select coalesce(r.referral_source_id, (select id from website)) as source,
           count(*) as requests,
           count(*) filter (where r.status = 'new' and
             ((r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') <= now()) as unapproved,
           count(*) filter (where r.customer_cancelled_at is not null) as customer_cancelled,
           count(*) filter (where r.status = 'rejected' and r.customer_cancelled_at is null) as staff_rejected
    from public.appointment_requests r
    where (select allowed from access)
    group by 1
  ), staff_cancellations as (
    select coalesce(r.referral_source_id, a.referral_source_id, p.referral_source_id) as source, count(*) as total
    from public.appointments a
    join public.patients p on p.id = a.patient_id
    left join public.appointment_requests r on r.id = a.request_id
    where a.status = 'cancelled' and a.cancelled_at is distinct from r.customer_cancelled_at
      and (select allowed from access)
    group by 1
  )
  select coalesce(r.source, a.source), coalesce(r.requests, 0), coalesce(r.unapproved, 0),
         coalesce(r.customer_cancelled, 0), coalesce(r.staff_rejected, 0) + coalesce(a.total, 0)
  from request_counts r full join staff_cancellations a using (source)
  where coalesce(r.source, a.source) is not null;
$$;

revoke execute on function public.home_appointment_referral_activity() from public, anon;
grant execute on function public.home_appointment_referral_activity() to authenticated;

notify pgrst, 'reload schema';
commit;
