begin;

-- Panel roles can read booking details and change the request status. The
-- website's server retains access to the cancellation hash and authorship fields.
revoke all on public.appointment_requests from public, anon, authenticated;
grant select (id, full_name, phone, email, age, issue, appointment_date, appointment_time,
              status, created_at, referral_source_id, customer_cancelled_at)
  on public.appointment_requests to authenticated;
grant update (status) on public.appointment_requests to authenticated;

-- Only the admin-checked source RPC can create a link. Existing links remain readable.
revoke insert on public.appointment_referral_links from authenticated;
drop policy if exists "admins add appointment referral links" on public.appointment_referral_links;

-- Preserve the original authenticated conversion RPC and its RLS checks.
-- Select only the columns it needs so it can run under the narrower grant.

create or replace function public.convert_appointment_request(
  p_request_id uuid,
  p_kind_id bigint,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_notes text
)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_request record;
  v_patient public.patients%rowtype;
  v_web_source_id bigint;
  v_appointment_id bigint;
  v_request_phone text;
begin
  if not public.is_active_staff() then
    raise exception 'Active staff only' using errcode = '42501';
  end if;
  if p_duration_minutes not in (15, 30, 45, 60, 90) then
    raise exception 'Appointment duration must be 15, 30, 45, 60 or 90 minutes'
      using errcode = '23514';
  end if;
  if p_kind_id is null or p_starts_at is null then
    raise exception 'Appointment date, time and kind are required' using errcode = '23514';
  end if;

  select id, full_name, phone, status into v_request
    from public.appointment_requests
   where id = p_request_id
   for update;
  if not found then
    raise exception 'Appointment request not found' using errcode = '23503';
  end if;
  if v_request.status <> 'new' then
    raise exception 'Appointment request is already resolved' using errcode = '23514';
  end if;
  v_request_phone := regexp_replace(v_request.phone, '[^0-9]', '', 'g');
  if left(v_request_phone, 2) = '00' then
    v_request_phone := substr(v_request_phone, 3);
  end if;
  if length(v_request_phone) = 11 and left(v_request_phone, 1) = '0' then
    v_request_phone := '90' || substr(v_request_phone, 2);
  elsif length(v_request_phone) = 10 then
    v_request_phone := '90' || v_request_phone;
  end if;
  if v_request_phone !~ '^[1-9][0-9]{7,14}$' then
    raise exception 'Appointment request needs a valid phone number' using errcode = '23514';
  end if;
  v_request_phone := '+' || v_request_phone;

  select id into v_web_source_id
    from public.referral_sources
   where lower(btrim(name)) = lower('Web sitesi')
   order by id
   limit 1;
  if v_web_source_id is null then
    raise exception 'Web sitesi referral source not found' using errcode = '23503';
  end if;

  select * into v_patient
    from public.patients
   where active
     and regexp_replace(phone, '[^0-9]', '', 'g') =
         regexp_replace(v_request_phone, '[^0-9]', '', 'g')
     and lower(btrim(full_name)) = lower(btrim(v_request.full_name))
   order by id
   limit 1
   for update;

  if not found then
    insert into public.patients (
      full_name, phone, record_type, referral_source_id, registered_on
    )
    values (
      btrim(v_request.full_name),
      v_request_phone,
      'candidate',
      v_web_source_id,
      (now() at time zone 'Europe/Istanbul')::date
    )
    returning * into v_patient;
  end if;

  insert into public.appointments (
    patient_id, kind_id, starts_at, ends_at, status, referral_source_id, request_id, notes
  )
  values (
    v_patient.id,
    p_kind_id,
    p_starts_at,
    p_starts_at + make_interval(mins => p_duration_minutes),
    'waiting',
    v_web_source_id,
    v_request.id,
    nullif(btrim(coalesce(p_notes, '')), '')
  )
  returning id into v_appointment_id;

  update public.appointment_requests
     set status = 'converted'
   where id = v_request.id;

  return v_appointment_id;
end;
$$;

notify pgrst, 'reload schema';
commit;
