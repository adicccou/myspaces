-- Durable provider-independent customer, purchase, subscription, and activation registry.
alter table public.paid_license_keys
  add column if not exists provider_order_id text,
  add column if not exists provider_order_item_id text,
  add column if not exists provider_benefit_grant_id text,
  add column if not exists plan_name text,
  add column if not exists variant_id text,
  add column if not exists variant_name text,
  add column if not exists activation_limit integer,
  add column if not exists instances_count integer not null default 0,
  add column if not exists activation_count_baseline integer not null default 0,
  add column if not exists disabled boolean not null default false,
  add column if not exists provider_created_at timestamptz,
  add column if not exists source_data jsonb not null default '{}'::jsonb,
  add column if not exists last_provider_sync_at timestamptz;

create table if not exists public.paid_customers (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_customer_id text,
  user_id uuid references auth.users(id) on delete set null,
  customer_email text,
  normalized_email text generated always as (nullif(lower(trim(customer_email)), '')) stored,
  customer_name text,
  status text not null default 'unknown',
  subscriptions_count integer,
  orders_count integer,
  mrr text,
  total_revenue_currency text,
  provider_created_at timestamptz,
  source_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_customer_id),
  unique (provider, normalized_email)
);

create index if not exists paid_customers_user_idx on public.paid_customers (user_id);

create table if not exists public.paid_subscriptions (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_subscription_id text not null,
  provider_customer_id text,
  user_id uuid references auth.users(id) on delete set null,
  customer_email text,
  product_id text,
  product_name text,
  status text not null,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean,
  source_data jsonb not null default '{}'::jsonb,
  last_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_subscription_id)
);

create index if not exists paid_subscriptions_email_idx on public.paid_subscriptions (lower(customer_email));

create table if not exists public.paid_license_activations (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.paid_license_keys(id) on delete restrict,
  installation_id_sha256 text not null,
  provider_instance_id text,
  user_id uuid references auth.users(id) on delete set null,
  activation_source text not null check (activation_source in ('provider', 'database')),
  status text not null default 'active' check (status in ('active', 'deactivated')),
  first_activated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  deactivated_at timestamptz,
  source_data jsonb not null default '{}'::jsonb,
  unique (license_id, installation_id_sha256)
);

create index if not exists paid_license_activations_license_idx
  on public.paid_license_activations (license_id, status);

create table if not exists public.paid_license_validation_events (
  id uuid primary key default gen_random_uuid(),
  license_id uuid references public.paid_license_keys(id) on delete set null,
  provider text,
  result text not null check (result in ('provider_valid', 'provider_invalid', 'provider_unavailable', 'database_fallback', 'activation_denied')),
  reason text,
  provider_status_code integer,
  installation_id_sha256 text,
  request_id text,
  created_at timestamptz not null default now()
);

create index if not exists paid_license_validation_events_created_idx
  on public.paid_license_validation_events (created_at desc);

create table if not exists public.paid_license_sync_jobs (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.paid_license_keys(id) on delete cascade,
  provider text not null,
  job_type text not null default 'refresh_provider_state',
  status text not null default 'pending' check (status in ('pending', 'processing', 'complete')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (license_id, provider, job_type)
);

create index if not exists paid_license_sync_jobs_due_idx
  on public.paid_license_sync_jobs (next_attempt_at) where status = 'pending';

alter table public.paid_customers enable row level security;
alter table public.paid_subscriptions enable row level security;
alter table public.paid_license_activations enable row level security;
alter table public.paid_license_validation_events enable row level security;
alter table public.paid_license_sync_jobs enable row level security;

revoke all on table public.paid_customers, public.paid_subscriptions,
  public.paid_license_activations, public.paid_license_validation_events,
  public.paid_license_sync_jobs from anon, authenticated;
grant all on table public.paid_customers, public.paid_subscriptions,
  public.paid_license_activations, public.paid_license_validation_events,
  public.paid_license_sync_jobs to service_role;
grant all on table public.paid_license_keys to service_role;

create or replace function public.register_paid_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.paid_customers (
    provider, provider_customer_id, user_id, customer_email,
    customer_name, status, source_data
  ) values (
    'myspaces', new.id::text, new.id, new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    'registered', jsonb_build_object('source', 'auth.users')
  )
  on conflict (provider, provider_customer_id) do update set
    user_id = excluded.user_id,
    customer_email = excluded.customer_email,
    customer_name = coalesce(excluded.customer_name, paid_customers.customer_name),
    updated_at = now();
  return new;
end;
$$;

drop trigger if exists register_paid_customer_after_auth_insert on auth.users;
create trigger register_paid_customer_after_auth_insert
after insert on auth.users
for each row execute function public.register_paid_customer();

create or replace function public.activate_paid_license(
  p_key_sha256 text,
  p_installation_id_sha256 text,
  p_user_id uuid,
  p_activation_source text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  license_row public.paid_license_keys%rowtype;
  activation_row public.paid_license_activations%rowtype;
  active_installations integer;
  effective_usage integer;
begin
  select * into license_row
  from public.paid_license_keys
  where key_sha256 = p_key_sha256
  for update;

  if not found then return jsonb_build_object('valid', false, 'reason', 'not_found'); end if;
  if license_row.disabled or license_row.status not in ('active', 'inactive', 'granted') then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;
  if license_row.expires_at is not null and license_row.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;

  select * into activation_row
  from public.paid_license_activations
  where license_id = license_row.id
    and installation_id_sha256 = p_installation_id_sha256
    and status = 'active'
  for update;

  if found then
    update public.paid_license_activations
      set last_seen_at = now(), user_id = coalesce(p_user_id, user_id)
      where id = activation_row.id;
    return jsonb_build_object('valid', true, 'duplicate', true, 'license_id', license_row.id);
  end if;

  select count(*)::integer into active_installations
  from public.paid_license_activations
  where license_id = license_row.id and status = 'active';
  effective_usage := greatest(coalesce(license_row.activation_count_baseline, 0), 0) + active_installations;
  if license_row.activation_limit is not null and effective_usage >= license_row.activation_limit then
    return jsonb_build_object('valid', false, 'reason', 'activation_limit');
  end if;

  insert into public.paid_license_activations (
    license_id, installation_id_sha256, user_id, activation_source
  ) values (
    license_row.id, p_installation_id_sha256, p_user_id,
    case when p_activation_source = 'provider' then 'provider' else 'database' end
  );

  update public.paid_license_keys
  set instances_count = greatest(coalesce(instances_count, 0), effective_usage + 1),
      updated_at = now()
  where id = license_row.id;

  return jsonb_build_object('valid', true, 'duplicate', false, 'license_id', license_row.id);
end;
$$;

revoke all on function public.register_paid_customer() from public, anon, authenticated;
revoke all on function public.activate_paid_license(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.activate_paid_license(text, text, uuid, text) to service_role;

create or replace function public.claim_paid_license_sync_jobs(p_limit integer default 50)
returns setof public.paid_license_sync_jobs
language sql
security definer
set search_path = public
as $$
  with due as (
    select id
    from public.paid_license_sync_jobs
    where (status = 'pending' and next_attempt_at <= now())
       or (status = 'processing' and updated_at < now() - interval '5 minutes')
    order by next_attempt_at, created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  update public.paid_license_sync_jobs jobs
  set status = 'processing', attempts = jobs.attempts + 1, updated_at = now()
  from due
  where jobs.id = due.id
  returning jobs.*;
$$;

revoke all on function public.claim_paid_license_sync_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_paid_license_sync_jobs(integer) to service_role;
