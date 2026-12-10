\set ON_ERROR_STOP on

begin;

do $$
declare
  day date := (date_trunc('week', current_date) + interval '2 weeks')::date;
  request_key uuid;
  patient_key bigint;
  kind_key bigint;
  saved_detail text;
begin
  if has_function_privilege('service_role', 'public.find_daily_appointments(date,text,bigint,bigint,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.find_daily_appointments(date,text,bigint,bigint,uuid)', 'EXECUTE') then
    raise exception 'Raw appointment lookup must stay private';
  end if;

  insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
  values ('037 Original Name', '05550370037', 'original037@example.test', day, '09:30') returning id into request_key;

  begin
    insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
    values ('037 Different Name', '+90 (0) 555 037 00 37', 'different037@example.test', day, '10:30');
    raise exception 'Changing the name, email, and number formatting must not bypass the daily guard';
  exception when unique_violation then
    if sqlerrm <> 'appointment_person_day_conflict' then raise; end if;
  end;

  set local role service_role;
  if (select booking_time from public.website_appointment_conflict_time(day, '037 ORIGINAL NAME', '0090 555 037 00 37'))
      is distinct from '09:30'
    or exists (select 1 from public.website_appointment_conflict_time(day, '037 Different Name', '05550370037')) then
    raise exception 'Only matching booking details should return the existing time to the form';
  end if;
  reset role;

  select id into kind_key from public.appointment_kinds where key = 'checkup';
  insert into public.patients (full_name, phone) values ('037 Panel Name', '+905550370037') returning id into patient_key;
  begin
    insert into public.appointments (patient_id, kind_id, starts_at, ends_at)
    values (patient_key, kind_key, (day + time '10:30') at time zone 'Europe/Istanbul', (day + time '11:00') at time zone 'Europe/Istanbul');
    raise exception 'Panel creation must respect the pending website request';
  exception when unique_violation then
    get stacked diagnostics saved_detail = pg_exception_detail;
    if sqlerrm <> 'appointment_person_day_conflict' or saved_detail not like 'pending %09:30' then raise; end if;
  end;

  update public.appointment_requests set status = 'rejected' where id = request_key;
  insert into public.appointments (patient_id, kind_id, starts_at, ends_at)
  values (patient_key, kind_key, (day + time '10:30') at time zone 'Europe/Istanbul', (day + time '11:00') at time zone 'Europe/Istanbul');

  begin
    insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
    values ('037 Different Name', '5550370037', 'different037@example.test', day, '11:30');
    raise exception 'Website bookings must respect the appointment created in the panel';
  exception when unique_violation then
    if sqlerrm <> 'appointment_person_day_conflict' then raise; end if;
  end;

  insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
  values ('037 Panel Name', '5550370037', 'different037@example.test', day + 1, '11:30');
end;
$$;

rollback;
