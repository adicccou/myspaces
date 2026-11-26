-- Distinguish provider-verified keys from keys recovered from a provider export.
alter table public.paid_license_keys
  add column if not exists verification_source text not null default 'provider';

alter table public.paid_license_keys
  drop constraint if exists paid_license_keys_verification_source_check;

alter table public.paid_license_keys
  add constraint paid_license_keys_verification_source_check
  check (verification_source in ('provider', 'legacy_export'));
