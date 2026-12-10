\set ON_ERROR_STOP on

begin;

do $$
begin
  if has_column_privilege('anon', 'public.appointment_requests', 'id', 'SELECT')
    or has_column_privilege('authenticated', 'public.appointment_requests', 'cancellation_token_hash', 'SELECT')
    or has_column_privilege('authenticated', 'public.appointment_requests', 'cancellation_token_hash', 'UPDATE')
    or has_column_privilege('authenticated', 'public.appointment_requests', 'customer_cancelled_at', 'UPDATE')
    or has_table_privilege('authenticated', 'public.appointment_referral_links', 'INSERT')
    or has_table_privilege('authenticated', 'public.appointment_referral_visits', 'SELECT')
    or has_table_privilege('authenticated', 'public.appointment_undo_receipts', 'SELECT')
    or has_function_privilege('authenticated', 'public.cancel_website_appointment(text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.get_appointment_form_context(bigint,text,text,bigint,uuid,date)', 'EXECUTE') then
    raise exception 'A booking permission is broader than expected';
  end if;
end;
$$;

set local role service_role;

insert into public.appointment_requests (
  id, full_name, phone, email, appointment_date, appointment_time, cancellation_token_hash
) values
  ('32000000-0000-0000-0000-000000000010', 'Booking Access Test', '+905551234510',
   'booking-access@example.test', current_date + 2, '09:00', repeat('a', 64)),
  ('32000000-0000-0000-0000-000000000020', 'Booking Cancel Test', '+905551234520',
   'booking-cancel@example.test', current_date + 3, '09:00', repeat('b', 64));

do $$
begin
  if not public.cancel_website_appointment(repeat('b', 64)) then
    raise exception 'The website could not cancel its pending request';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}', true);

do $$
begin
  if exists (select id from public.appointment_request_queue) then
    raise exception 'Request queue returned rows before two-factor authentication';
  end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', true);

do $$
declare
  booking bigint;
begin
  if not exists (
    select id from public.appointment_request_queue
    where id = '32000000-0000-0000-0000-000000000020'
      and status = 'rejected' and customer_cancelled_at is not null
  ) then
    raise exception 'Staff cannot read the current cancellation status from the queue';
  end if;

  booking := public.convert_appointment_request(
    '32000000-0000-0000-0000-000000000010',
    (select id from public.appointment_kinds where key = 'checkup'),
    ((current_date + 2) + time '09:00') at time zone 'Europe/Istanbul',
    30,
    null
  );
  if booking is null or not exists (
    select id from public.appointment_request_queue
    where id = '32000000-0000-0000-0000-000000000010' and status = 'converted'
  ) then
    raise exception 'Staff could not convert the website request';
  end if;
end;
$$;

rollback;
