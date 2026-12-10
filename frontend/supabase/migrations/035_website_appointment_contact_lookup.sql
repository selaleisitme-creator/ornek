begin;

-- Mirror the daily booking guard and expose only the existing slot and state.
create function public.website_appointment_conflict_time(p_day date, p_name text, p_phone text)
returns table (booking_time text, booking_status text)
language sql stable security definer set search_path = '' as $$
  with contact as (
    select public.appointment_name_key(p_name) as name, public.appointment_phone_key(p_phone) as phone
  ), matches as (
    select (a.starts_at at time zone 'Europe/Istanbul')::time as slot, 'confirmed'::text as status, 0 as priority
    from public.appointments a
    join public.patients p on p.id = a.patient_id
    cross join contact
    where a.status <> 'cancelled'
      and a.starts_at >= (p_day::timestamp at time zone 'Europe/Istanbul')
      and a.starts_at < ((p_day + 1)::timestamp at time zone 'Europe/Istanbul')
      and contact.name <> '' and contact.phone <> ''
      and public.appointment_name_key(p.full_name) = contact.name
      and public.appointment_phone_key(p.phone) = contact.phone
    union all
    select r.appointment_time::time, 'pending', 1
    from public.appointment_requests r
    cross join contact
    where r.status = 'new' and r.customer_cancelled_at is null and r.appointment_date = p_day
      and contact.name <> '' and contact.phone <> ''
      and public.appointment_name_key(r.full_name) = contact.name
      and public.appointment_phone_key(r.phone) = contact.phone
  )
  select to_char(date '2000-01-01' + slot, 'HH24:MI'), status
  from matches
  order by priority, slot
  limit 1;
$$;

-- Only the hash is stored, so the panel can issue an additional link when asked.
-- Lock the request before the appointment, as in the customer cancellation RPC.
create function public.issue_website_appointment_management_link(p_appointment_id bigint, p_token_hash text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare request_key uuid;
begin
  if not public.is_active_staff() then
    raise exception 'Active staff only' using errcode = '42501';
  end if;

  select request_id into request_key from public.appointments where id = p_appointment_id;
  perform 1 from public.appointment_requests
    where id = request_key and status = 'converted' and customer_cancelled_at is null for update;
  if not found then return false; end if;

  perform 1 from public.appointments
    where id = p_appointment_id and request_id = request_key
      and status = 'waiting' and ends_at > clock_timestamp() for update;
  if not found then return false; end if;

  insert into public.appointment_management_links(request_id, token_hash) values (request_key, p_token_hash);
  return true;
end;
$$;

revoke all on function public.website_appointment_conflict_time(date, text, text),
  public.issue_website_appointment_management_link(bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.website_appointment_conflict_time(date, text, text) to service_role;
grant execute on function public.issue_website_appointment_management_link(bigint, text) to authenticated;

notify pgrst, 'reload schema';
commit;
