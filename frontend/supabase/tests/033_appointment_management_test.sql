\set ON_ERROR_STOP on

begin;

do $$
declare
  monday date := (date_trunc('week', current_date) + interval '2 weeks')::date;
  first_slot timestamptz;
  proposed_slot timestamptz;
  request_key uuid;
  proposal_key uuid;
  booking_key bigint;
  kind_key bigint;
  first_hash text := repeat('1', 64);
  confirmed_hash text := repeat('2', 64);
  changed_hash text := repeat('3', 64);
begin
  first_slot := (monday + time '09:00') at time zone 'Europe/Istanbul';
  proposed_slot := (monday + time '10:00') at time zone 'Europe/Istanbul';
  if has_table_privilege('authenticated', 'public.appointment_management_links', 'SELECT')
    or has_table_privilege('authenticated', 'public.appointment_change_requests', 'INSERT')
    or has_function_privilege('anon', 'public.get_managed_website_appointment(text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.submit_website_appointment_change(text,timestamptz,text)', 'EXECUTE')
    or has_function_privilege('service_role', 'public.review_website_appointment(uuid,uuid,boolean,text,jsonb)', 'EXECUTE') then
    raise exception 'Unexpected permission for appointment management';
  end if;

  set local role service_role;
  perform public.create_managed_website_appointment(jsonb_build_object('full_name', '033 Appointment Test',
    'phone', '+905550330033', 'email', '033-appointment@example.test',
    'appointment_date', monday, 'appointment_time', '09:00'), first_hash);
  if public.get_managed_website_appointment(first_hash)->>'status' is distinct from 'pending' then
    raise exception 'Original link cannot read a pending request';
  end if;
  perform public.submit_website_appointment_change(first_hash, proposed_slot, 'Before first approval');
  reset role;

  select request_id into request_key from public.appointment_management_links where token_hash = first_hash;
  select id into kind_key from public.appointment_kinds where key = 'checkup';
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}', true);
  if exists (select 1 from public.list_website_appointment_changes()) then raise exception 'Proposal read before MFA'; end if;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);
  select change_id into proposal_key from public.list_website_appointment_changes() where request_id = request_key;
  if proposal_key is null then raise exception 'Proposed new slot missing from staff queue'; end if;
  booking_key := (public.review_website_appointment(request_key, proposal_key, true, confirmed_hash,
    jsonb_build_object('kindId', kind_key, 'durationMinutes', 30, 'startsAt', first_slot))->>'appointmentId')::bigint;
  if booking_key is null or (select starts_at from public.appointments where id = booking_key) is distinct from proposed_slot then
    raise exception 'First approval did not use the proposed slot';
  end if;

  reset role;
  set local role service_role;
  if public.get_managed_website_appointment(confirmed_hash)->>'status' is distinct from 'confirmed' then
    raise exception 'WhatsApp link cannot read the confirmed booking';
  end if;
  perform public.submit_website_appointment_change(first_hash, first_slot, null);
  reset role;

  -- An overlapping appointment is created after the customer proposes the slot.
  insert into public.patients(full_name, phone) values ('033 Occupied Slot', '+905550330099');
  insert into public.appointments(patient_id, kind_id, starts_at, ends_at)
    select id, kind_key, first_slot, first_slot + interval '30 minutes' from public.patients where phone = '+905550330099';
  set local role authenticated;
  select change_id into proposal_key from public.list_website_appointment_changes() where request_id = request_key;
  begin
    perform public.review_website_appointment(request_key, proposal_key, true, changed_hash);
    raise exception 'An overlapping change was approved';
  exception when exclusion_violation then null;
  end;
  if (select starts_at from public.appointments where id = booking_key) is distinct from proposed_slot then
    raise exception 'Original appointment was altered when approval failed';
  end if;

  reset role;
  update public.appointments set status = 'attended' where id = booking_key;
  if public.get_managed_website_appointment(first_hash) is not null then raise exception 'Completed booking exposed by old link'; end if;
  perform public.prune_appointment_management_links();
  if exists (select 1 from public.appointment_management_links where request_id = request_key)
    or not exists (select 1 from public.appointments where id = booking_key)
    or not exists (select 1 from public.appointment_change_requests where id = proposal_key) then
    raise exception 'Expected cleanup of link hashes only';
  end if;
end;
$$;

rollback;
