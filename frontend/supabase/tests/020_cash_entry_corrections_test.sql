\set ON_ERROR_STOP on
begin;

select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-2222-2222-222222222222","aal":"aal2"}', true);

set local role authenticated;

do $$
declare
  original_id bigint;
  latest_id bigint;
  history jsonb;
begin
  insert into public.cash_entries (direction, entry_date, amount, payment_method)
  values ('expense', date '2041-09-01', 15000, (select min(code) from public.payment_methods))
  returning id into original_id;

  perform public.correct_cash_entry(original_id, 1500);
  select id into strict latest_id from public.cash_entries where replaces = original_id;
  perform public.correct_cash_entry(latest_id, 1200);

  select previous_amounts into strict history from public.ledger_entries
  where month = date '2041-09-01' and source = 'cash_entry';
  if history is distinct from '[1500, 15000]'::jsonb then
    raise exception 'Unexpected correction history: %', history;
  end if;

  if (select total_expense from public.ledger_monthly where month = date '2041-09-01')
    is distinct from 1200::numeric then
    raise exception 'Monthly total did not reflect the corrected amount';
  end if;
end;
$$;

rollback;