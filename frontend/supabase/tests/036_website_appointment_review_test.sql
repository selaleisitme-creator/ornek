\set ON_ERROR_STOP on

begin;

do $$
declare
  day date := (date_trunc('week', current_date) + interval '2 weeks')::date;
  request_key uuid;
  proposal_key uuid;
  receipt jsonb;
  slots text[];
  slot timestamptz := (day + time '14:30') at time zone 'Europe/Istanbul';
  management_hash text := repeat('8', 64);
begin
  if has_function_privilege('anon', 'public.reject_website_appointment(uuid,uuid,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.website_appointment_change_times(text,date)', 'EXECUTE')
    or has_column_privilege('authenticated', 'public.appointment_requests', 'rejection_reason', 'UPDATE') then
    raise exception 'Unexpected access to rejection or appointment availability';
  end if;

  insert into public.appointment_requests (full_name, phone, email, appointment_date, appointment_time)
  values ('036 Busy Time', '+905550360037', 'busy036@example.test', day, '14:00');
  set local role service_role;
  perform public.create_managed_website_appointment(jsonb_build_object('full_name', '036 Review',
    'phone', '+905550360036', 'email', 'review036@example.test',
    'appointment_date', day, 'appointment_time', '09:30'), management_hash);
  slots := public.website_appointment_change_times(management_hash, day);
  if slots is null or '14:00' = any(slots) or '09:30' = any(slots) or not ('14:30' = any(slots)) then
    raise exception 'Only the free change times must be offered';
  end if;
  if public.website_appointment_change_times(repeat('0', 64), day) is not null then
    raise exception 'An invalid link must return no schedule';
  end if;
  begin
    perform public.submit_website_appointment_change(management_hash, slot - interval '30 minutes', null);
    raise exception 'Expected the server to reject a previously booked slot';
  exception when exclusion_violation then
    if sqlerrm <> 'appointment_change_slot_taken' then raise; end if;
  end;
  perform public.submit_website_appointment_change(management_hash, slot, null);
  reset role;

  select request_id into request_key from public.appointment_management_links where token_hash = management_hash;
  select id into proposal_key from public.appointment_change_requests where request_id = request_key;
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}', true);
  begin
    perform public.reject_website_appointment(request_key, proposal_key, 'Saat dolu.');
    raise exception 'A staff member without MFA cannot reject a proposal';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);
  perform public.reject_website_appointment(request_key, proposal_key, '  Başka bir saat seçin.  ');
  reset role;

  set local role service_role;
  if public.get_managed_website_appointment(management_hash)#>>'{change,rejectionReason}' is distinct from 'Başka bir saat seçin.'
    or public.get_managed_website_appointment(management_hash)->>'status' is distinct from 'pending' then
    raise exception 'A rejected change must show its reason and preserve the original request';
  end if;
  reset role;

  set local role authenticated;
  begin
    perform public.reject_website_appointment(request_key, null, ' ');
    raise exception 'Expected a rejection to require a reason';
  exception when invalid_parameter_value then null;
  end;
  receipt := public.reject_website_appointment(request_key, null, 'Yeni bir tarih seçin.');
  reset role;
  set local role service_role;
  if public.get_managed_website_appointment(management_hash)->>'rejectionReason' is distinct from 'Yeni bir tarih seçin.'
    or public.get_managed_website_appointment(management_hash)->>'status' is distinct from 'rejected'
    or public.website_appointment_change_times(management_hash, day) is not null then
    raise exception 'The private link must show why the original request was rejected';
  end if;
  reset role;

  set local role authenticated;
  perform public.undo_appointment_action((receipt->>'undoId')::uuid);
  reset role;
  if (select rejection_reason from public.appointment_requests where id = request_key) is not null then
    raise exception 'Undo must clear the request rejection reason';
  end if;
end;
$$;

rollback;
