\set ON_ERROR_STOP on

begin;

do $$
declare
  day date := (date_trunc('week', current_date) + interval '2 weeks')::date;
  request_key uuid;
  booking_key bigint;
  manual_patient bigint;
  kind_key bigint;
  original_hash text := repeat('4', 64);
  panel_hash text := repeat('5', 64);
  booking record;
begin
  if has_function_privilege('anon', 'public.website_appointment_conflict_time(date,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.website_appointment_conflict_time(date,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.issue_website_appointment_management_link(bigint,text)', 'EXECUTE')
    or has_function_privilege('service_role', 'public.issue_website_appointment_management_link(bigint,text)', 'EXECUTE')
    or has_table_privilege('authenticated', 'public.appointment_management_links', 'INSERT') then
    raise exception 'Unexpected permission for a booking lookup or a management link';
  end if;

  select id into kind_key from public.appointment_kinds where key = 'checkup';
  insert into public.patients (full_name, phone) values ('035 Manual Booking', '+905550350036') returning id into manual_patient;
  insert into public.appointments (patient_id, kind_id, starts_at, ends_at) values
    (manual_patient, kind_key, (day + time '11:30') at time zone 'Europe/Istanbul', (day + time '12:00') at time zone 'Europe/Istanbul');

  set local role service_role;
  perform public.create_managed_website_appointment(jsonb_build_object('full_name', '035 Web Booking',
    'phone', '05550350035', 'email', '035-appointment@example.test',
    'appointment_date', day, 'appointment_time', '09:30'), original_hash);
  select * into booking from public.website_appointment_conflict_time(day, ' 035 WEB  Booking ', '+90 555 035 00 35');
  if booking.booking_time is distinct from '09:30' or booking.booking_status is distinct from 'pending' then
    raise exception 'A pending request must match on normalized name and phone';
  end if;
  if exists (select 1 from public.website_appointment_conflict_time(day, 'Other Name', '05550350035'))
    or exists (select 1 from public.website_appointment_conflict_time(day, '035 Web Booking', '05550350037'))
    or exists (select 1 from public.website_appointment_conflict_time(day + 1, '035 Web Booking', '05550350035')) then
    raise exception 'A different name, phone, or day must return no booking';
  end if;
  select * into booking from public.website_appointment_conflict_time(day, '035 Manual Booking', '05550350036');
  if booking.booking_time is distinct from '11:30' or booking.booking_status is distinct from 'confirmed' then
    raise exception 'An appointment created in the panel must return its slot';
  end if;
  reset role;

  select request_id into request_key from public.appointment_management_links where token_hash = original_hash;
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);
  booking_key := (public.review_website_appointment(request_key, null, true, repeat('6', 64),
    jsonb_build_object('kindId', kind_key, 'durationMinutes', 30, 'startsAt', (day + time '10:00') at time zone 'Europe/Istanbul'))->>'appointmentId')::bigint;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}', true);
  begin
    perform public.issue_website_appointment_management_link(booking_key, panel_hash);
    raise exception 'Cannot issue a link before MFA';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);
  if public.issue_website_appointment_management_link(booking_key, panel_hash) is distinct from true then
    raise exception 'Active staff must be able to issue a link for the confirmed booking';
  end if;
  reset role;

  set local role service_role;
  select * into booking from public.website_appointment_conflict_time(day, '035 Web Booking', '05550350035');
  if booking.booking_time is distinct from '10:00' or booking.booking_status is distinct from 'confirmed' then
    raise exception 'Conflicts must use the current time instead of the requested time';
  end if;
  if public.get_managed_website_appointment(panel_hash)->>'status' is distinct from 'confirmed'
    or public.get_managed_website_appointment(original_hash)->>'status' is distinct from 'confirmed' then
    raise exception 'Both the original link and the link issued in the panel must work';
  end if;
  if public.cancel_managed_website_appointment(panel_hash) is distinct from true then
    raise exception 'The link issued in the panel must allow customer cancellation';
  end if;
  if public.get_managed_website_appointment(original_hash) is not null
    or exists (select 1 from public.website_appointment_conflict_time(day, '035 Web Booking', '05550350035')) then
    raise exception 'A customer cancellation must invalidate links and remove the active conflict';
  end if;
  reset role;

  set local role authenticated;
  if public.issue_website_appointment_management_link(booking_key, repeat('7', 64)) is distinct from false then
    raise exception 'Cancelled appointments must not get new links';
  end if;
end;
$$;

rollback;
