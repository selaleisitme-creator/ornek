begin;

do $$
declare
  website_id bigint;
  google_ids bigint[];
begin
  select id into strict website_id from public.referral_sources where lower(btrim(name)) = 'web sitesi';
  select array_agg(id) into google_ids from public.referral_sources
  where lower(btrim(name)) in ('google', 'google arama');

  insert into public.appointment_referral_links (referral_source_id, code)
  values (website_id, 'kaynak-' || website_id) on conflict (referral_source_id) do nothing;
  update public.referral_sources set active = true, visible = true where id = website_id;

  update public.appointment_referral_visits set referral_source_id = website_id where referral_source_id = any (google_ids);
  update public.appointment_requests set referral_source_id = website_id where referral_source_id = any (google_ids);
  update public.appointments set referral_source_id = website_id where referral_source_id = any (google_ids);
  update public.patients set referral_source_id = website_id where referral_source_id = any (google_ids);

  -- Keep old public link codes valid while removing the separate reporting row.
  update public.referral_sources set active = false, visible = false where id = any (google_ids);
end;
$$;

commit;
