begin;

alter table public.cash_entries
  add column reversal_of bigint unique references public.cash_entries (id),
  add column replaces bigint unique references public.cash_entries (id),
  add constraint cash_entries_replaces_earlier check (replaces < id);

-- Match the original day, direction and payment method so all ledger totals net out.
create function public.prepare_cash_entry_reversal()
returns trigger language plpgsql set search_path = '' as $$
declare
  original public.cash_entries%rowtype;
begin
  select * into original from public.cash_entries where id = new.reversal_of;
  if not found or original.reversal_of is not null then
    raise exception 'Invalid cash entry for reversal' using errcode = '22023';
  end if;

  new.entry_date := original.entry_date;
  new.direction := original.direction;
  new.amount := original.amount;
  new.payment_method := original.payment_method;
  new.expense_category_id := original.expense_category_id;
  new.counterparty_name := original.counterparty_name;
  new.template_id := null;
  new.created_by := auth.uid();
  new.created_at := now();
  new.description := 'Düzeltme #' || original.id;
  return new;
end;
$$;

create trigger prepare_cash_entry_reversal
before insert on public.cash_entries
for each row when (new.reversal_of is not null)
execute function public.prepare_cash_entry_reversal();

create function public.correct_cash_entry(entry_id bigint, new_amount numeric)
returns void language plpgsql set search_path = '' as $$
declare
  original public.cash_entries%rowtype;
begin
  if not public.is_accounting_staff() then
    raise exception 'Accounting access required' using errcode = '42501';
  end if;
  select * into strict original from public.cash_entries where id = entry_id and reversal_of is null;
  if new_amount is null or new_amount <= 0 or new_amount >= 1e10
    or new_amount <> round(new_amount, 2) or new_amount = original.amount then
    raise exception 'Invalid correction amount' using errcode = '22023';
  end if;
  insert into public.cash_entries (reversal_of) values (entry_id);
  insert into public.cash_entries (replaces, entry_date, direction, amount, payment_method,
    expense_category_id, template_id, counterparty_name, description)
  values (entry_id, original.entry_date, original.direction, new_amount, original.payment_method,
    original.expense_category_id, original.template_id, original.counterparty_name, original.description);
end;
$$;

revoke all on function public.correct_cash_entry(bigint, numeric) from public;
grant execute on function public.correct_cash_entry(bigint, numeric) to authenticated;

create or replace view public.ledger_entries
with (security_invoker = true)
as
with sale_details as (
  select
    si.sale_id,
    string_agg(b.name || ' ' || pr.name, ', ' order by si.id) filter (where pr.id is not null) as devices,
    string_agg(su.serial_no, ', ' order by si.id) filter (where su.serial_no is not null)       as serials,
    string_agg(si.mold_type, ', ' order by si.id) filter (where si.mold_type is not null)       as molds,
    string_agg(distinct case when si.service_id is not null then sv.name
                             when pr.category = 'device' then 'Cihaz satışı'
                             else 'Ürün satışı' end, ', ')                                       as operations
  from public.sale_items si
  left join public.stock_units su on su.id = si.stock_unit_id
  left join public.products pr    on pr.id = su.product_id
  left join public.brands b       on b.id = pr.brand_id
  left join public.services sv    on sv.id = si.service_id
  group by si.sale_id
),
ledger_rows as (
  -- 1) Payments: income on the payment date
  select
    'sale_payment'::text                      as source,
    sp.id                                     as source_id,
    1                                         as source_order,
    sp.paid_on                                as entry_date,
    'income'::text                            as direction,
    coalesce(pt.full_name, s.customer_name)   as full_name,
    coalesce(pt.phone, s.customer_phone)      as phone,
    sd.devices                                as device,
    sd.serials                                as serial_no,
    sd.molds                                  as mold_type,
    sd.operations                             as operation,
    null::text                                as expense_type,
    sp.amount,
    pm.ledger_label                           as payment_label,
    case sp.payer when 'sgk' then 'SGK ödemesi · ' || s.sale_no else s.sale_no end as description
  from public.sale_payments sp
  join public.sales s            on s.id = sp.sale_id
  join public.payment_methods pm on pm.code = sp.payment_method
  left join public.patients pt   on pt.id = s.patient_id
  left join sale_details sd      on sd.sale_id = s.id

  union all

  -- 2) Refunds: expense on the refund date
  select
    'refund', r.id, 2, r.refunded_on, 'expense',
    coalesce(pt.full_name, s.customer_name),
    coalesce(pt.phone, s.customer_phone),
    b.name || ' ' || pr.name,
    su.serial_no,
    null,
    'İade',
    'İade',
    r.amount,
    pm.ledger_label,
    r.reason
  from public.refunds r
  join public.sale_items si       on si.id = r.sale_item_id
  join public.sales s             on s.id = si.sale_id
  join public.payment_methods pm  on pm.code = r.payment_method
  left join public.patients pt    on pt.id = s.patient_id
  left join public.stock_units su on su.id = si.stock_unit_id
  left join public.products pr    on pr.id = su.product_id
  left join public.brands b       on b.id = pr.brand_id

  union all

  -- 3) Stock purchases: expense on the receipt date, one row per unit
  select
    'stock_unit', su.id, 3, sr.received_on, 'expense',
    sup.name,
    null,
    b.name || ' ' || pr.name,
    su.serial_no,
    null,
    null,
    'Stok alışı',
    su.purchase_price,
    pm.ledger_label,
    sr.note
  from public.stock_units su
  join public.stock_receipts sr  on sr.id = su.receipt_id
  join public.products pr        on pr.id = su.product_id
  join public.brands b           on b.id = pr.brand_id
  join public.payment_methods pm on pm.code = sr.payment_method
  left join public.suppliers sup on sup.id = sr.supplier_id
  where su.purchase_price > 0
    -- A unit entered by mistake was never paid for (Faz 1 decision 2); damaged or returned units stay.
    and not exists (select 1 from public.stock_removals rm
                     where rm.stock_unit_id = su.id and rm.reason = 'entry_error')

  union all

  -- 4) Manual cash entries
  select
    'cash_entry', ce.id, 4, ce.entry_date, ce.direction,
    ce.counterparty_name,
    null,
    null,
    null,
    null,
    null,
    ec.name,
    ce.amount,
    pm.ledger_label,
    ce.description
  from public.cash_entries ce
  join public.payment_methods pm         on pm.code = ce.payment_method
  left join public.expense_categories ec on ec.id = ce.expense_category_id
  where ce.reversal_of is null
    and not exists (select 1 from public.cash_entries correction where correction.reversal_of = ce.id)
)
select
  source,
  source_id,
  date_trunc('month', entry_date)::date                     as month,
  case direction when 'income' then 'GELİR' else 'GİDER' end as income_expense,
  full_name,
  phone,
  device,
  serial_no,
  mold_type,
  operation,
  expense_type,
  amount,
  payment_label,
  entry_date,
  sum(case direction when 'income' then amount else -amount end) over (
    partition by date_trunc('month', entry_date)
    order by entry_date, source_order, source_id
    rows between unbounded preceding and current row
  )                                                          as running_total,
  description,
  case when source = 'cash_entry' then (
    with recursive history as (
      select previous.amount, previous.replaces, 1 as depth
      from public.cash_entries current_entry
      join public.cash_entries previous on previous.id = current_entry.replaces
      where current_entry.id = source_id
      union all
      select previous.amount, previous.replaces, history.depth + 1
      from history join public.cash_entries previous on previous.id = history.replaces
    )
    select jsonb_agg(amount order by depth) from history
  ) end as previous_amounts
from ledger_rows
where public.is_accounting_staff();

commit;
