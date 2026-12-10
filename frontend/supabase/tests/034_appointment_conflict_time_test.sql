\set ON_ERROR_STOP on

begin;

do $$
declare
  day date := (current_timestamp at time zone 'Europe/Istanbul')::date + 7;
  fixture_id uuid;
  booking record;
begin
  if has_function_privilege('anon', 'public.website_appointment_conflict_time(date,text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.website_appointment_conflict_time(date,text,text,text)', 'EXECUTE') then
    raise exception 'Website conflict lookup must be private to the booking backend';
  end if;

  insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
  values ('034 Conflict Test', '05550340034', '034-appointment@example.test', day, '09:30') returning id into fixture_id;

  set local role service_role;
  select * into booking from public.website_appointment_conflict_time(day, ' 034  CONFLICT Test ', '+90 555 034 00 34', '034-APPOINTMENT@example.test');
  if booking.booking_time is distinct from '09:30' or booking.booking_status is distinct from 'pending' then
    raise exception 'Expected the original website request time for matching details';
  end if;
  if exists (select 1 from public.website_appointment_conflict_time(day, '034 Conflict Test', '05550340034', 'different@example.test')) then
    raise exception 'A different email must not receive the existing time';
  end if;
  reset role;

  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);
  set local role authenticated;
  perform public.convert_appointment_request(fixture_id, (select id from public.appointment_kinds where key = 'checkup'),
    (day + time '10:30') at time zone 'Europe/Istanbul', 30, null);
  reset role;

  set local role service_role;
  select * into booking from public.website_appointment_conflict_time(day, '034 Conflict Test', '05550340034', '034-appointment@example.test');
  if booking.booking_time is distinct from '10:30' or booking.booking_status is distinct from 'confirmed' then
    raise exception 'Expected the actual confirmed time instead of the original request time';
  end if;
  reset role;

  update public.appointments set status = 'cancelled', cancelled_at = now() where request_id = fixture_id;
  set local role service_role;
  if exists (select 1 from public.website_appointment_conflict_time(day, '034 Conflict Test', '05550340034', '034-appointment@example.test')) then
    raise exception 'A cancelled booking must not be disclosed as an active appointment';
  end if;
end;
$$;

rollback;
