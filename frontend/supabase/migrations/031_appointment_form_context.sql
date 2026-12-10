begin;

-- Use the same identity keys as the per-day booking trigger.
grant execute on function public.appointment_name_key(text), public.appointment_phone_key(text) to authenticated;

create function public.get_appointment_form_context(
  p_patient_id bigint,
  p_full_name text,
  p_phone text,
  p_appointment_id bigint,
  p_request_id uuid,
  p_booking_date date
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with identity as (
    select r.full_name, r.phone from public.appointment_requests r where r.id = p_request_id
    union all
    select p_full_name, p_phone where p_request_id is null
  ),
  matched_patients as (
    select p.id
    from public.patients p
    where (p_request_id is null and p.id = p_patient_id)
      or exists (
        select 1 from identity i
        where public.appointment_name_key(p.full_name) = public.appointment_name_key(i.full_name)
          and public.appointment_phone_key(p.phone) = public.appointment_phone_key(i.phone)
      )
  ),
  bookings as (
    select a.id, a.starts_at, k.name as kind_name,
           (a.starts_at at time zone 'Europe/Istanbul')::date = p_booking_date as same_day
    from matched_patients p
    join public.appointments a on a.patient_id = p.id
    join public.appointment_kinds k on k.id = a.kind_id
    where a.id is distinct from p_appointment_id
      and a.status <> 'cancelled'
      and (
        (a.status = 'waiting' and a.starts_at >= now())
        or (
          a.starts_at >= (p_booking_date::timestamp at time zone 'Europe/Istanbul')
          and a.starts_at < ((p_booking_date + 1)::timestamp at time zone 'Europe/Istanbul')
        )
      )
  ),
  latest_note as (
    select n.title, n.body
    from matched_patients p
    join public.patient_notes n on n.patient_id = p.id
    order by n.noted_on desc, n.id desc
    limit 1
  )
  select jsonb_build_object(
    'bookings', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', id, 'startsAt', starts_at, 'kindName', kind_name, 'sameDay', same_day)
        order by same_day desc nulls last, starts_at, id
      )
      from bookings
    ), '[]'::jsonb),
    'latestNote', (select to_jsonb(latest_note) from latest_note)
  );
$$;

revoke all on function public.get_appointment_form_context(bigint, text, text, bigint, uuid, date)
  from public, anon, service_role;
grant execute on function public.get_appointment_form_context(bigint, text, text, bigint, uuid, date)
  to authenticated;

notify pgrst, 'reload schema';
commit;
