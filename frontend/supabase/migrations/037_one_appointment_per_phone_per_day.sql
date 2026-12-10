begin;

create or replace function public.appointment_phone_key(phone text)
returns text
language sql immutable strict set search_path = '' as $$
  with normalized as (
    select regexp_replace(phone, '[^0-9]', '', 'g') as digits
  ), international as (
    select case
      when digits like '00%' then substr(digits, 3)
      when ltrim(phone) like '+%' then digits
      when digits ~ '^0[0-9]{10}$' then '90' || substr(digits, 2)
      when length(digits) = 10 then '90' || digits
      else digits
    end as digits
    from normalized
  )
  select nullif(case when digits ~ '^900[0-9]{10}$' then '90' || substr(digits, 4) else digits end, '')
  from international;
$$;

create function public.find_daily_appointments(
  p_day date, p_phone_key text, p_patient_id bigint, p_appointment_id bigint, p_request_id uuid
)
returns table (starts_at timestamptz, booking_status text, booking_name text)
language sql stable set search_path = '' as $$
  select a.starts_at, 'confirmed'::text, p.full_name
  from public.appointments a
  join public.patients p on p.id = a.patient_id
  where a.id is distinct from p_appointment_id
    and a.status <> 'cancelled'
    and a.starts_at >= (p_day::timestamp at time zone 'Europe/Istanbul')
    and a.starts_at < ((p_day + 1)::timestamp at time zone 'Europe/Istanbul')
    and (a.patient_id = p_patient_id or public.appointment_phone_key(p.phone) = p_phone_key)
  union all
  select (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul', 'pending', r.full_name
  from public.appointment_requests r
  where r.id is distinct from p_request_id
    and r.status = 'new' and r.customer_cancelled_at is null
    and r.appointment_date = p_day
    and public.appointment_phone_key(r.phone) = p_phone_key;
$$;

create or replace function public.check_daily_appointment()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  booking_day date;
  patient_key bigint;
  appointment_key bigint;
  request_key uuid;
  phone_key text;
  conflict record;
begin
  if tg_table_name = 'appointment_requests' then
    if new.status <> 'new' then return new; end if;
    booking_day := new.appointment_date;
    request_key := new.id;
    phone_key := public.appointment_phone_key(new.phone);
    if tg_op = 'UPDATE' then
      if old.status = 'new' and old.appointment_date = booking_day
        and public.appointment_phone_key(old.phone) is not distinct from phone_key then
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
    select public.appointment_phone_key(p.phone) into phone_key from public.patients p where p.id = patient_key;
  end if;

  if phone_key is not null or patient_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'daily-appointment-phone',
      booking_day - date '2000-01-01', coalesce(phone_key, 'patient-' || patient_key::text)), 0));
  end if;

  select b.starts_at, b.booking_status into conflict
  from public.find_daily_appointments(booking_day, phone_key, patient_key, appointment_key, request_key) b
  order by b.booking_status, b.starts_at
  limit 1;
  if found then
    if tg_table_name = 'appointments' then
      raise exception 'appointment_person_day_conflict' using errcode = '23505',
        detail = conflict.booking_status || ' ' || to_char(conflict.starts_at at time zone 'Europe/Istanbul', 'DD.MM.YYYY HH24:MI');
    end if;
    raise exception 'appointment_person_day_conflict' using errcode = '23505';
  end if;
  return new;
end;
$$;

-- A different name cannot bypass the guard. The public form only shows the time
-- when the visitor also enters the booking's name.
create or replace function public.website_appointment_conflict_time(p_day date, p_name text, p_phone text)
returns table (booking_time text, booking_status text)
language sql stable security definer set search_path = '' as $$
  select to_char(b.starts_at at time zone 'Europe/Istanbul', 'HH24:MI'), b.booking_status
  from public.find_daily_appointments(p_day, public.appointment_phone_key(p_phone), null, null, null) b
  where public.appointment_name_key(b.booking_name) = public.appointment_name_key(p_name)
  order by b.booking_status, b.starts_at
  limit 1;
$$;

revoke all on function public.find_daily_appointments(date, text, bigint, bigint, uuid)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
