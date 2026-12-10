begin;

-- Short-lived receipts are private to the RPCs. Undo uses the stored values and
-- row versions, so it cannot overwrite a change made after the original action.
create table public.appointment_undo_receipts (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  undone boolean not null default false,
  appointment_id bigint,
  appointment_version text,
  previous_appointment jsonb,
  request_id uuid,
  request_version text,
  contact_id bigint,
  reminder_offset text,
  patient_id bigint,
  patient_version text,
  candidate_created boolean not null default false,
  previous_phone text
);

create index appointment_undo_receipts_expiry_idx on public.appointment_undo_receipts (expires_at);
alter table public.appointment_undo_receipts enable row level security;
revoke all on public.appointment_undo_receipts from public, anon, authenticated, service_role;

create function public.apply_appointment_action(p_action text, p_input jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt public.appointment_undo_receipts%rowtype;
  appointment public.appointments%rowtype;
  request public.appointment_requests%rowtype;
  patient public.patients%rowtype;
  selected_patient bigint := (p_input->>'patientId')::bigint;
  status_value text := p_input->>'status';
  draft_id uuid;
  contact_time timestamptz;
  phone_before text;
begin
  if not public.is_active_staff() then
    raise exception 'Active staff only' using errcode = '42501';
  end if;

  receipt.actor := auth.uid();
  receipt.candidate_created := false;
  if p_action in ('convert', 'reject') then
    receipt.request_id := (p_input->>'requestId')::uuid;
    select * into request from public.appointment_requests where id = receipt.request_id for update;
    if not found or request.status <> 'new' or request.customer_cancelled_at is not null then
      raise exception 'appointment_request_resolved' using errcode = '23514';
    end if;
  else
    receipt.appointment_id := (p_input->>'appointmentId')::bigint;
  end if;

  if receipt.appointment_id is not null then
    select * into appointment from public.appointments where id = receipt.appointment_id for update;
    if not found then raise exception 'appointment_undo_conflict' using errcode = '23514'; end if;
    if p_action in ('save', 'status') then
      receipt.previous_appointment := to_jsonb(appointment);
    end if;
  end if;

  case p_action
    when 'save' then
      select phone into phone_before from public.patients where id = selected_patient for update;
      receipt.appointment_id := public.save_appointment(
        receipt.appointment_id, selected_patient, p_input->>'patientName', p_input->>'patientPhone',
        (p_input->>'kindId')::bigint, (p_input->>'startsAt')::timestamptz, (p_input->>'durationMinutes')::integer,
        status_value, (p_input->>'referralSourceId')::bigint, p_input->>'notes'
      );
    when 'convert' then
      receipt.appointment_id := public.convert_appointment_request(
        receipt.request_id, (p_input->>'kindId')::bigint, (p_input->>'startsAt')::timestamptz,
        (p_input->>'durationMinutes')::integer, p_input->>'notes'
      );
    when 'reject' then
      update public.appointment_requests set status = 'rejected' where id = receipt.request_id;
    when 'status' then
      if appointment.id is null or appointment.status = 'cancelled'
        or status_value is null or status_value not in ('attended', 'no_show', 'cancelled') then
        raise exception 'appointment_undo_conflict' using errcode = '23514';
      end if;
      if appointment.status = status_value then return jsonb_build_object('appointmentId', appointment.id); end if;
      update public.appointments
      set status = status_value, cancelled_at = case when status_value = 'cancelled' then now() end
      where id = appointment.id;
    when 'contact' then
      draft_id := (p_input->>'draftId')::uuid;
      contact_time := public.record_appointment_whatsapp_contact(appointment.id, draft_id);
      if contact_time = now() then
        select id into receipt.contact_id from public.patient_contacts
        where appointment_id = appointment.id and whatsapp_draft_id = draft_id;
      end if;
    when 'reminder' then
      receipt.reminder_offset := p_input->>'offset';
      perform public.record_appointment_reminder_sent(appointment.id, receipt.reminder_offset);
      select id into strict receipt.contact_id from public.patient_contacts
      where appointment_id = appointment.id and purpose = 'reminder' and contacted_at = now();
    else
      raise exception 'Unknown appointment action' using errcode = '23514';
  end case;

  if p_action = 'contact' and receipt.contact_id is null then
    return jsonb_build_object('appointmentId', receipt.appointment_id, 'contactedAt', contact_time);
  end if;

  if p_action in ('save', 'convert') then
    select p.* into patient from public.appointments a join public.patients p on p.id = a.patient_id
    where a.id = receipt.appointment_id;
    receipt.candidate_created := patient.record_type = 'candidate'
      and patient.created_at = now() and patient.created_by is not distinct from receipt.actor;
    if receipt.candidate_created or (phone_before is not null and phone_before <> patient.phone) then
      receipt.patient_id := patient.id;
      receipt.previous_phone := phone_before;
      select xmin::text into receipt.patient_version from public.patients where id = patient.id;
    end if;
  end if;

  if receipt.contact_id is null then
    select xmin::text into receipt.appointment_version from public.appointments where id = receipt.appointment_id;
    select xmin::text into receipt.request_version from public.appointment_requests where id = receipt.request_id;
  end if;

  delete from public.appointment_undo_receipts where expires_at <= now();
  insert into public.appointment_undo_receipts (
    actor, appointment_id, appointment_version, previous_appointment, request_id, request_version,
    contact_id, reminder_offset, patient_id, patient_version, candidate_created, previous_phone
  ) values (
    receipt.actor, receipt.appointment_id, receipt.appointment_version, receipt.previous_appointment,
    receipt.request_id, receipt.request_version, receipt.contact_id, receipt.reminder_offset,
    receipt.patient_id, receipt.patient_version, receipt.candidate_created, receipt.previous_phone
  ) returning id into receipt.id;
  return jsonb_build_object('undoId', receipt.id, 'appointmentId', receipt.appointment_id, 'contactedAt', contact_time);
end;
$$;

create function public.undo_appointment_action(p_undo_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt public.appointment_undo_receipts%rowtype;
  previous public.appointments%rowtype;
  version text;
begin
  if not public.is_active_staff() then
    raise exception 'Active staff only' using errcode = '42501';
  end if;
  select * into receipt from public.appointment_undo_receipts
  where id = p_undo_id and actor = auth.uid() and expires_at > now() for update;
  if not found then raise exception 'appointment_undo_expired' using errcode = '23514'; end if;
  if receipt.undone then return; end if;

  if receipt.request_id is not null then
    select xmin::text into version from public.appointment_requests
    where id = receipt.request_id and customer_cancelled_at is null
      and (appointment_date + appointment_time::time) at time zone 'Europe/Istanbul' > clock_timestamp()
    for update;
    if version is distinct from receipt.request_version then
      raise exception 'appointment_undo_conflict' using errcode = '23514';
    end if;
  end if;
  if receipt.appointment_version is not null then
    select xmin::text into version from public.appointments where id = receipt.appointment_id for update;
    if version is distinct from receipt.appointment_version then
      raise exception 'appointment_undo_conflict' using errcode = '23514';
    end if;
  end if;
  if receipt.patient_id is not null then
    select xmin::text into version from public.patients where id = receipt.patient_id for update;
    if version is distinct from receipt.patient_version then
      raise exception 'appointment_undo_conflict' using errcode = '23514';
    end if;
  end if;

  if receipt.contact_id is not null then
    -- Serialize with contact/booking actions and undo only the recorded contact.
    perform 1 from public.appointments where id = receipt.appointment_id for update;
    if receipt.reminder_offset is not null then
      update public.appointment_reminders set sent_at = null
      where appointment_id = receipt.appointment_id and reminder_offset = receipt.reminder_offset;
    end if;
    delete from public.patient_contacts where id = receipt.contact_id;
  elsif receipt.appointment_id is not null then
    if receipt.previous_appointment is null then
      delete from public.appointment_reminders where appointment_id = receipt.appointment_id and sent_at is null;
      delete from public.appointments where id = receipt.appointment_id;
    else
      previous := jsonb_populate_record(null::public.appointments, receipt.previous_appointment);
      update public.appointments
      set patient_id = previous.patient_id, kind_id = previous.kind_id, starts_at = previous.starts_at,
          ends_at = previous.ends_at, status = previous.status, cancelled_at = previous.cancelled_at,
          referral_source_id = previous.referral_source_id, notes = previous.notes
      where id = receipt.appointment_id;
    end if;
  end if;

  if receipt.request_id is not null then
    update public.appointment_requests set status = 'new' where id = receipt.request_id;
  end if;
  if receipt.candidate_created then
    delete from public.patients where id = receipt.patient_id;
  elsif receipt.previous_phone is not null then
    update public.patients set phone = receipt.previous_phone where id = receipt.patient_id;
  end if;
  update public.appointment_undo_receipts set undone = true where id = receipt.id;
exception
  when foreign_key_violation then
    raise exception 'appointment_undo_linked_records' using errcode = '23514';
end;
$$;

revoke all on function public.apply_appointment_action(text, jsonb), public.undo_appointment_action(uuid)
  from public, anon, service_role;
grant execute on function public.apply_appointment_action(text, jsonb), public.undo_appointment_action(uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
