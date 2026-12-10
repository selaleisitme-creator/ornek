begin;

create or replace function public.home_visible_referral_visitors()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct v.visitor_id)
  from public.appointment_referral_visits v
  join public.referral_sources s on s.id = v.referral_source_id
  where s.active and s.visible and public.is_active_staff();
$$;

create or replace function public.home_attended_patients_total()
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select count(distinct a.patient_id)
  from public.appointments a
  where a.status = 'attended';
$$;

revoke execute on function public.home_visible_referral_visitors() from public, anon;
revoke execute on function public.home_attended_patients_total() from public, anon;
grant execute on function public.home_visible_referral_visitors() to authenticated;
grant execute on function public.home_attended_patients_total() to authenticated;

notify pgrst, 'reload schema';

commit;
