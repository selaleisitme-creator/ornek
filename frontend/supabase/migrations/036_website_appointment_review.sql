begin;

alter table public.appointment_requests
  add column rejection_reason text check (length(rejection_reason) between 1 and 500);
alter table public.appointment_change_requests
  add column rejection_reason text check (length(rejection_reason) between 1 and 500);

create function public.clear_website_appointment_rejection()
returns trigger
language plpgsql set search_path = '' as $$
begin
  new.rejection_reason := null;
  return new;
end;
$$;

create trigger clear_website_appointment_rejection
before update of status on public.appointment_requests
for each row when (old.status = 'rejected' and new.status <> 'rejected')
execute function public.clear_website_appointment_rejection();

create function public.reject_website_appointment(p_request_id uuid, p_change_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  reason text := btrim(p_reason);
  result jsonb;
begin
  if not public.is_active_staff() then raise exception 'Active staff only' using errcode = '42501'; end if;
  if reason is null or length(reason) not between 1 and 500 then
    raise exception 'appointment_rejection_reason_invalid' using errcode = '22023';
  end if;

  if p_change_id is null then
    result := public.apply_appointment_action('reject', jsonb_build_object('requestId', p_request_id));
    update public.appointment_requests set rejection_reason = reason where id = p_request_id;
    return result;
  end if;

  perform public.review_website_appointment(p_request_id, p_change_id, false, null);
  update public.appointment_change_requests set rejection_reason = reason where id = p_change_id;
  return null;
end;
$$;

create or replace function public.get_managed_website_appointment(p_token_hash text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'startsAt', current_slot.starts_at,
    'status', case
      when r.status = 'rejected' then 'rejected'
      when current_slot.starts_at <= now() then 'in_progress'
      when a.id is not null then 'confirmed' else 'pending' end,
    'rejectionReason', case when r.status = 'rejected' then r.rejection_reason end,
    'change', case when c.id is not null and r.status <> 'rejected' then jsonb_build_object(
      'startsAt', c.proposed_starts_at,
      'status', case when c.status = 'pending' and (c.proposed_starts_at <= now() or c.original_starts_at <> current_slot.starts_at)
        then 'expired' else c.status end,
      'rejectionReason', case when c.status = 'rejected' then c.rejection_reason end) end
  )
  from public.appointment_management_links l
  join public.appointment_requests r on r.id = l.request_id
  left join public.appointments a on a.request_id = r.id
  cross join lateral (select coalesce(a.starts_at, (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') as starts_at) current_slot
  left join lateral (
    select * from public.appointment_change_requests where request_id = r.id order by created_at desc, id desc limit 1
  ) c on true
  where l.token_hash = p_token_hash and r.customer_cancelled_at is null
    and (a.id is null or a.status = 'waiting') and coalesce(a.ends_at, current_slot.starts_at) > now();
$$;

create function public.website_change_slot_taken(p_request_id uuid, p_starts_at timestamptz, p_duration interval)
returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.appointment_requests r
    where r.id <> p_request_id and r.status <> 'rejected' and r.customer_cancelled_at is null
      and r.appointment_date = (p_starts_at at time zone 'Europe/Istanbul')::date
      and r.appointment_time = to_char(p_starts_at at time zone 'Europe/Istanbul', 'HH24:MI')
  ) or exists (
    select 1 from public.appointments a
    where a.request_id is distinct from p_request_id and a.status in ('waiting', 'attended')
      and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(p_starts_at, p_starts_at + p_duration, '[)')
  );
$$;

create function public.website_appointment_change_times(p_token_hash text, p_day date)
returns text[]
language sql stable security definer set search_path = '' as $$
  select array(
    select to_char(slot.starts_at at time zone 'Europe/Istanbul', 'HH24:MI')
    from unnest(array[
      '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
      '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00'
    ]::time[]) as available(time)
    cross join lateral (select (p_day + available.time) at time zone 'Europe/Istanbul' as starts_at) slot
    where extract(isodow from p_day) <> 7 and slot.starts_at > now()
      and slot.starts_at <> current_slot.starts_at
      and not public.website_change_slot_taken(r.id, slot.starts_at, coalesce(a.ends_at - a.starts_at, interval '30 minutes'))
    order by slot.starts_at
  )
  from public.appointment_management_links l
  join public.appointment_requests r on r.id = l.request_id
  left join public.appointments a on a.request_id = r.id
  cross join lateral (select coalesce(a.starts_at, (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') as starts_at) current_slot
  where l.token_hash = p_token_hash and r.customer_cancelled_at is null
    and (r.status = 'new' or (r.status = 'converted' and a.status = 'waiting'))
    and current_slot.starts_at > now();
$$;

create function public.check_website_change_slot()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare duration interval;
begin
  select ends_at - starts_at into duration from public.appointments where request_id = new.request_id;
  if public.website_change_slot_taken(new.request_id, new.proposed_starts_at, coalesce(duration, interval '30 minutes')) then
    raise exception 'appointment_change_slot_taken' using errcode = '23P01';
  end if;
  return new;
end;
$$;

create trigger check_website_change_slot
before insert on public.appointment_change_requests
for each row execute function public.check_website_change_slot();

revoke all on function public.clear_website_appointment_rejection(),
  public.reject_website_appointment(uuid, uuid, text),
  public.website_change_slot_taken(uuid, timestamptz, interval),
  public.website_appointment_change_times(text, date), public.check_website_change_slot()
  from public, anon, authenticated, service_role;
grant execute on function public.reject_website_appointment(uuid, uuid, text) to authenticated;
grant execute on function public.website_appointment_change_times(text, date) to service_role;

notify pgrst, 'reload schema';
commit;
