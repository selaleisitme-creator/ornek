begin;

-- Return only the time and state of a website request after its contact details match.
-- The same-day booking trigger still decides whether a new request may be created.
create function public.website_appointment_conflict_time(p_day date, p_name text, p_phone text, p_email text)
returns table (booking_time text, booking_status text)
language sql stable security definer set search_path = '' as $$
  select to_char(slot.starts_at at time zone 'Europe/Istanbul', 'HH24:MI'),
    case when r.status = 'converted' then 'confirmed' else 'pending' end
  from public.appointment_requests r
  left join public.appointments a on a.request_id = r.id
  cross join lateral (
    select coalesce(a.starts_at, (r.appointment_date + r.appointment_time::time) at time zone 'Europe/Istanbul') as starts_at
  ) slot
  where (slot.starts_at at time zone 'Europe/Istanbul')::date = p_day
    and r.customer_cancelled_at is null
    and ((r.status = 'new' and slot.starts_at > now()) or (r.status = 'converted' and a.status = 'waiting'))
    and public.appointment_name_key(r.full_name) = public.appointment_name_key(p_name)
    and public.appointment_phone_key(r.phone) = public.appointment_phone_key(p_phone)
    and lower(btrim(r.email)) = lower(btrim(p_email))
    and btrim(p_email) <> ''
  order by (r.status = 'converted') desc, slot.starts_at
  limit 1;
$$;

revoke all on function public.website_appointment_conflict_time(date, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.website_appointment_conflict_time(date, text, text, text) to service_role;

notify pgrst, 'reload schema';
commit;
