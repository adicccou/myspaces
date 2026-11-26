-- Delivery audit for MySpaces license emails. License key values remain in the
-- encrypted paid_license_keys ledger and are never copied into this table.

create table if not exists public.paid_license_email_deliveries (
  id uuid primary key default gen_random_uuid(),
  provider_grant_id text not null unique,
  provider_customer_id text not null,
  provider_license_id text not null,
  customer_email text not null,
  provider_email_id text,
  status text not null check (status in ('sent')),
  sent_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists paid_license_email_deliveries_email_idx
  on public.paid_license_email_deliveries (lower(customer_email));

alter table public.paid_license_email_deliveries enable row level security;
revoke all on table public.paid_license_email_deliveries from anon, authenticated;
grant all on table public.paid_license_email_deliveries to service_role;
