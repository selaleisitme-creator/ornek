begin;

create function public.appointment_phone_key(phone text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select case
    when digits like '00%' then substr(digits, 3)
    when ltrim(phone) like '+%' then digits
    when length(digits) = 11 and left(digits, 1) = '0' then '90' || substr(digits, 2)
    when length(digits) = 10 then '90' || digits
    else digits
  end
  from (select regexp_replace(phone, '[^0-9]', '', 'g') as digits) normalized;
$$;

create function public.appointment_name_key(full_name text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select lower(btrim(regexp_replace(full_name, '[[:space:]]+', ' ', 'g')));
$$;

-- Web requests and panel appointments share the same clinic-day lock. Existing
-- bookings stay in place, and edits that keep the person and day may still proceed.
create function public.check_daily_appointment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  booking_day date;
  patient_key bigint;
  appointment_key bigint;
  request_key uuid;
  person_name text;
  person_phone text;
begin
  if tg_table_name = 'appointment_requests' then
    if new.status <> 'new' then return new; end if;
    booking_day := new.appointment_date;
    request_key := new.id;
    person_name := public.appointment_name_key(new.full_name);
    person_phone := public.appointment_phone_key(new.phone);
    if tg_op = 'UPDATE' then
      if old.status = 'new' and old.appointment_date = booking_day
        and public.appointment_name_key(old.full_name) = person_name
        and public.appointment_phone_key(old.phone) = person_phone then
        return new;
      end if;
    end if;
  else
    if new.status = 'cancelled' then return new; end if;
    booking_day := (new.starts_at at time zone 'Europe/Istanbul')::date;
    patient_key := new.patient_id;
    appointment_key := new.id;
    request_key := new.request_id;
    if tg_op = 'UPDATE' then
      if old.status <> 'cancelled' and old.patient_id = patient_key
        and (old.starts_at at time zone 'Europe/Istanbul')::date = booking_day
        and old.request_id is not distinct from request_key then
        return new;
      end if;
    end if;
    select public.appointment_name_key(p.full_name), public.appointment_phone_key(p.phone)
      into person_name, person_phone from public.patients p where p.id = patient_key;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    concat_ws('|', 'daily-appointment', booking_day - date '2000-01-01', person_name, person_phone), 0
  ));

  if exists (
    select 1 from public.appointments a
    join public.patients p on p.id = a.patient_id
    where a.id is distinct from appointment_key
      and a.status <> 'cancelled'
      and a.starts_at >= (booking_day::timestamp at time zone 'Europe/Istanbul')
      and a.starts_at < ((booking_day + 1)::timestamp at time zone 'Europe/Istanbul')
      and (a.patient_id = patient_key or (
        public.appointment_name_key(p.full_name) = person_name
        and public.appointment_phone_key(p.phone) = person_phone
      ))
  ) or exists (
    select 1 from public.appointment_requests r
    where r.id is distinct from request_key
      and r.status = 'new'
      and r.appointment_date = booking_day
      and public.appointment_name_key(r.full_name) = person_name
      and public.appointment_phone_key(r.phone) = person_phone
  ) then
    raise exception 'appointment_person_day_conflict' using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke execute on function public.appointment_phone_key(text), public.appointment_name_key(text),
  public.check_daily_appointment() from public, anon, authenticated, service_role;

create trigger appointment_requests_one_person_per_day
before insert or update of status, appointment_date, full_name, phone on public.appointment_requests
for each row execute function public.check_daily_appointment();

create trigger appointments_one_person_per_day
before insert or update of status, starts_at, patient_id, request_id on public.appointments
for each row execute function public.check_daily_appointment();

commit;
