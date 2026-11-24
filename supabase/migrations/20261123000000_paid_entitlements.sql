-- Private billing ledger for Polar purchases and verified MySpaces licenses.
-- License keys are encrypted by an Edge Function before they reach this table.

create table if not exists public.paid_purchases (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_event_id text not null unique,
  provider_customer_id text,
  provider_order_id text,
  provider_subscription_id text,
  customer_email text,
  product_id text,
  product_name text,
  status text not null,
  amount integer,
  currency text,
  occurred_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists paid_purchases_email_idx on public.paid_purchases (lower(customer_email));
create index if not exists paid_purchases_customer_idx on public.paid_purchases (provider, provider_customer_id);

create table if not exists public.paid_license_keys (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('polar', 'lemonsqueezy')),
  provider_license_id text,
  provider_customer_id text,
  user_id uuid references auth.users(id) on delete set null,
  customer_email text,
  product_id text,
  product_name text,
  key_sha256 text not null unique,
  key_ciphertext text not null,
  status text not null,
  expires_at timestamptz,
  last_verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists paid_license_keys_user_idx on public.paid_license_keys (user_id);
create index if not exists paid_license_keys_email_idx on public.paid_license_keys (lower(customer_email));

alter table public.paid_purchases enable row level security;
alter table public.paid_license_keys enable row level security;

revoke all on table public.paid_purchases from anon, authenticated;
revoke all on table public.paid_license_keys from anon, authenticated;
grant all on table public.paid_purchases to service_role;
grant all on table public.paid_license_keys to service_role;
