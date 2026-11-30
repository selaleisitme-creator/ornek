begin;

alter table public.expense_templates
  add column direction text not null default 'expense'
  check (direction in ('income', 'expense'));

drop index public.expense_templates_name_key;
create unique index expense_templates_name_key
  on public.expense_templates (direction, lower(btrim(name)))
  where active;

commit;
