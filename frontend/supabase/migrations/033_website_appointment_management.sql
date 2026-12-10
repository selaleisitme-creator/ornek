begin;

create table public.appointment_management_links (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.appointment_requests(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$')
);

create index appointment_management_links_request_idx on public.appointment_management_links(request_id);

create table public.appointment_change_requests (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.appointment_requests(id) on delete cascade,
  original_starts_at timestamptz not null,
  proposed_starts_at timestamptz not null,
  note text check (length(note) <= 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create unique index appointment_change_requests_pending_idx
  on public.appointment_change_requests(request_id) where status = 'pending';
create index appointment_change_requests_latest_idx on public.appointment_change_requests(request_id, created_at desc);

alter table public.appointment_management_links enable row level security;
alter table public.appointment_change_requests enable row level security;
revoke all on public.appointment_management_links, public.appointment_change_requests from public, anon, authenticated, service_role;
grant select on public.appointment_management_links, public.appointment_change_requests to service_role;

create function public.create_managed_website_appointment(p_request jsonb, p_token_hash text)
returns void
language plpgsql security definer set search_path = '' as $$
declare request_key uuid;
begin
  insert into public.appointment_requests (
    full_name, phone, email, age, issue, appointment_date, appointment_time, cancellation_token_hash, referral_source_id
  ) values (
    p_request->>'full_name', p_request->>'phone', p_request->>'email', (p_request->>'age')::integer,
    p_request->>'issue', (p_request->>'appointment_date')::date, p_request->>'appointment_time',
    p_request->>'cancellation_token_hash', (p_request->>'referral_source_id')::bigint
  ) returning id into request_key;

  insert into public.appointment_management_links(request_id, token_hash) values (request_key, p_token_hash);
end;
$$;

create function public.get_managed_website_appointment(p_token_hash text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'startsAt', current_slot.starts_at,
    'status', case
      when r.status = 'rejected' then 'rejected'
      when current_slot.starts_at <= now() then 'in_progress'
      when a.id is not null then 'confirmed' else 'pending' end,
    'change', case when c.id is not null then jsonb_build_object('startsAt', c.proposed_starts_at, 'status',
      case when c.status = 'pending' and (c.proposed_starts_at <= now() or c.original_starts_at <> current_slot.starts_at)
           then 'expired' else c.status end) end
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

create function public.submit_website_appointment_change(p_token_hash text, p_starts_at timestamptz, p_note text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  request public.appointment_requests%rowtype;
  booking public.appointments%rowtype;
  original_slot timestamptz;
  proposed_time time := (p_starts_at at time zone 'Europe/Istanbul')::time;
begin
  select r.* into request from public.appointment_requests r
  join public.appointment_management_links l on l.request_id = r.id
  where l.token_hash = p_token_hash for update of r;
  if not found or request.status = 'rejected' or request.customer_cancelled_at is not null then
    raise exception 'appointment_management_unavailable' using errcode = 'P0001';
  end if;

  select * into booking from public.appointments where request_id = request.id for update;
  original_slot := coalesce(booking.starts_at, (request.appointment_date + request.appointment_time::time) at time zone 'Europe/Istanbul');
  if original_slot <= clock_timestamp() or (request.status = 'converted' and booking.status is distinct from 'waiting') then
    raise exception 'appointment_management_unavailable' using errcode = 'P0001';
  end if;
  if p_starts_at is null or p_starts_at <= clock_timestamp() or p_starts_at = original_slot
     or proposed_time not in ('09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
                             '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00')
     or extract(isodow from p_starts_at at time zone 'Europe/Istanbul') = 7
     or length(p_note) > 500 then
    raise exception 'appointment_change_invalid' using errcode = '22023';
  end if;

  update public.appointment_change_requests set status = 'rejected', resolved_at = now()
  where request_id = request.id and status = 'pending'
    and (proposed_starts_at <= clock_timestamp() or original_starts_at <> original_slot);

  insert into public.appointment_change_requests(request_id, original_starts_at, proposed_starts_at, note)
  values (request.id, original_slot, p_starts_at, nullif(btrim(p_note), ''))
  on conflict (request_id) where status = 'pending' do nothing;
  if not found then raise exception 'appointment_change_pending' using errcode = 'P0001'; end if;
end;
$$;

create function public.cancel_managed_website_appointment(p_token_hash text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  request public.appointment_requests%rowtype;
  booking public.appointments%rowtype;
  cancelled_at timestamptz := clock_timestamp();
begin
  select r.* into request from public.appointment_requests r
  join public.appointment_management_links l on l.request_id = r.id
  where l.token_hash = p_token_hash for update of r;
  if not found then return false; end if;
  if request.customer_cancelled_at is not null then return true; end if;
  if request.status = 'new' then
    if ((request.appointment_date + request.appointment_time::time) at time zone 'Europe/Istanbul') <= clock_timestamp() then return false; end if;
    update public.appointment_requests set status = 'rejected', customer_cancelled_at = cancelled_at where id = request.id;
  elsif request.status = 'converted' then
    select * into booking from public.appointments where request_id = request.id for update;
    if not found or booking.status <> 'waiting' or booking.starts_at <= clock_timestamp() then return false; end if;
    update public.appointments set status = 'cancelled', cancelled_at = clock_timestamp() where id = booking.id
    returning appointments.cancelled_at into cancelled_at;
    update public.appointment_requests set customer_cancelled_at = cancelled_at where id = request.id;
  else
    return false;
  end if;
  update public.appointment_change_requests set status = 'rejected', resolved_at = now()
  where request_id = request.id and status = 'pending';
  return true;
end;
$$;

create function public.list_website_appointment_changes()
returns table (change_id uuid, request_id uuid, full_name text, phone text, appointment_id bigint,
               original_starts_at timestamptz, proposed_starts_at timestamptz, note text)
language sql stable security definer set search_path = '' as $$
  select c.id, r.id, r.full_name, r.phone, a.id, c.original_starts_at, c.proposed_starts_at, c.note
  from public.appointment_change_requests c
  join public.appointment_requests r on r.id = c.request_id
  left join public.appointments a on a.request_id = r.id
  where public.is_active_staff() and c.status = 'pending' and c.proposed_starts_at > now()
    and c.original_starts_at > now() and r.customer_cancelled_at is null
    and ((r.status = 'new' and c.original_starts_at = (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul')
      or (a.status = 'waiting' and a.starts_at = c.original_starts_at))
  order by c.created_at;
$$;

-- The same transaction confirms the slot, resolves the proposal and saves the hash of the WhatsApp link.
create function public.review_website_appointment(p_request_id uuid, p_change_id uuid, p_approve boolean,
                                                   p_token_hash text, p_input jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  request public.appointment_requests%rowtype;
  booking public.appointments%rowtype;
  proposal public.appointment_change_requests%rowtype;
  original_slot timestamptz;
  chosen_slot timestamptz;
  local_slot timestamp;
  result jsonb;
begin
  if not public.is_active_staff() then raise exception 'Active staff only' using errcode = '42501'; end if;
  select * into request from public.appointment_requests where id = p_request_id for update;
  if not found or request.status = 'rejected' or request.customer_cancelled_at is not null then
    raise exception 'appointment_request_resolved' using errcode = '23514';
  end if;

  select * into booking from public.appointments where request_id = request.id for update;
  original_slot := coalesce(booking.starts_at, (request.appointment_date + request.appointment_time::time) at time zone 'Europe/Istanbul');
  select * into proposal from public.appointment_change_requests
  where request_id = request.id and status = 'pending' and original_starts_at = original_slot
    and proposed_starts_at > clock_timestamp() for update;
  if p_change_id is distinct from proposal.id or original_slot <= clock_timestamp()
     or (request.status = 'converted' and booking.status is distinct from 'waiting') then
    raise exception 'appointment_change_stale' using errcode = 'P0001';
  end if;

  if p_approve is false and proposal.id is not null then
    update public.appointment_change_requests set status = 'rejected', resolved_at = now() where id = proposal.id;
    return null;
  end if;
  if p_approve is distinct from true or (request.status = 'converted' and proposal.id is null) then
    raise exception 'appointment_change_stale' using errcode = 'P0001';
  end if;

  chosen_slot := coalesce(proposal.proposed_starts_at, (p_input->>'startsAt')::timestamptz);
  if chosen_slot is null or chosen_slot <= clock_timestamp() then
    raise exception 'appointment_change_invalid' using errcode = '22023';
  end if;
  local_slot := chosen_slot at time zone 'Europe/Istanbul';

  if proposal.id is not null then
    update public.appointment_requests
    set appointment_date = local_slot::date, appointment_time = to_char(local_slot, 'HH24:MI')
    where id = request.id;
  end if;

  if booking.id is null then
    result := public.apply_appointment_action('convert', p_input || jsonb_build_object('requestId', request.id, 'startsAt', chosen_slot));
    if proposal.id is not null then result := result - 'undoId'; end if;
  else
    update public.appointments set starts_at = chosen_slot, ends_at = chosen_slot + (booking.ends_at - booking.starts_at)
    where id = booking.id;
    delete from public.appointment_reminders where appointment_id = booking.id;
    result := jsonb_build_object('appointmentId', booking.id);
  end if;

  if proposal.id is not null then
    update public.appointment_change_requests set status = 'approved', resolved_at = now() where id = proposal.id;
  end if;
  insert into public.appointment_management_links(request_id, token_hash) values (request.id, p_token_hash);
  return result || jsonb_build_object('startsAt', chosen_slot, 'phone', request.phone, 'patientName', request.full_name);
end;
$$;

revoke execute on function public.create_managed_website_appointment(jsonb, text),
  public.get_managed_website_appointment(text), public.submit_website_appointment_change(text, timestamptz, text),
  public.cancel_managed_website_appointment(text), public.list_website_appointment_changes(),
  public.review_website_appointment(uuid, uuid, boolean, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_managed_website_appointment(jsonb, text),
  public.get_managed_website_appointment(text), public.submit_website_appointment_change(text, timestamptz, text),
  public.cancel_managed_website_appointment(text) to service_role;
grant execute on function public.list_website_appointment_changes(),
  public.review_website_appointment(uuid, uuid, boolean, text, jsonb) to authenticated;

create function public.prune_appointment_management_links()
returns void
language sql set search_path = '' as $$
  delete from public.appointment_management_links l
  using public.appointment_requests r left join public.appointments a on a.request_id = r.id
  where r.id = l.request_id
    and (r.customer_cancelled_at is not null or a.status in ('attended', 'no_show', 'cancelled')
      or coalesce(a.ends_at, (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') <= now());
$$;

revoke execute on function public.prune_appointment_management_links() from public, anon, authenticated, service_role;

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null
     and current_database() = coalesce(current_setting('cron.database_name', true), 'postgres') then
    perform cron.schedule('prune-appointment-management-links', '30 0 * * *', 'select public.prune_appointment_management_links()');
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
