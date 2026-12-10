begin;

alter table public.patient_contacts add column whatsapp_draft_id uuid;

create unique index patient_contacts_whatsapp_draft_idx
  on public.patient_contacts (appointment_id, whatsapp_draft_id);

-- Each confirmed draft records a contact. Retrying that same draft returns its original time.
create function public.record_appointment_whatsapp_contact(p_appointment_id bigint, p_draft_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_patient_id bigint;
  v_contacted_at timestamptz;
begin
  if p_draft_id is null then raise exception 'WhatsApp draft is required' using errcode = '23514'; end if;
  select patient_id into v_patient_id from public.appointments where id = p_appointment_id for update;
  if not found then raise exception 'Appointment not found' using errcode = '23503'; end if;

  insert into public.patient_contacts (patient_id, channel, purpose, appointment_id, whatsapp_draft_id)
  values (v_patient_id, 'whatsapp', 'general', p_appointment_id, p_draft_id)
  on conflict (appointment_id, whatsapp_draft_id) do nothing
  returning contacted_at into v_contacted_at;

  if v_contacted_at is null then
    select contacted_at into v_contacted_at from public.patient_contacts
    where appointment_id = p_appointment_id and whatsapp_draft_id = p_draft_id;
  end if;
  return v_contacted_at;
end;
$$;

revoke execute on function public.record_appointment_whatsapp_contact(bigint, uuid) from public, anon, service_role;
grant execute on function public.record_appointment_whatsapp_contact(bigint, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
