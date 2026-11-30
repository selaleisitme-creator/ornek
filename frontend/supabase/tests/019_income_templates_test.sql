\set ON_ERROR_STOP on

begin;

do $$
declare
  method text;
  template_name text := '019 migration test ' || txid_current();
  default_direction text;
begin
  select code into strict method from public.payment_methods order by code limit 1;

  insert into public.expense_templates (name, amount, payment_method)
    values (template_name, 10, method)
    returning direction into default_direction;
  if default_direction is distinct from 'expense' then
    raise exception 'Expected expense as the default direction';
  end if;

  insert into public.expense_templates (name, amount, payment_method, direction)
    values (template_name, 20, method, 'income');

  begin
    insert into public.expense_templates (name, amount, payment_method, direction)
      values (template_name, 30, method, 'income');
    raise exception 'Duplicate active income template was accepted';
  exception when unique_violation then
    null;
  end;

  begin
    insert into public.expense_templates (name, amount, payment_method, direction)
      values (template_name, 30, method, 'other');
    raise exception 'Invalid direction was accepted';
  exception when check_violation then
    null;
  end;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'expense_templates'
      and cmd = 'SELECT' and qual = 'is_accounting_staff()'
  ) or not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'expense_templates'
      and cmd = 'INSERT' and with_check = 'is_accounting_staff()'
  ) or not (
    select relrowsecurity from pg_class where oid = 'public.expense_templates'::regclass
  ) then
    raise exception 'Expected accounting staff read and insert policies';
  end if;
end $$;

rollback;
