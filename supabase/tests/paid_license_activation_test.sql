begin;

insert into public.paid_license_keys (
  provider, key_sha256, key_ciphertext, status, activation_limit, instances_count,
  activation_count_baseline, expires_at, disabled
) values
  ('lemonsqueezy', repeat('a', 64), 'test-ciphertext', 'inactive', 1, 0, 0, null, false),
  ('lemonsqueezy', repeat('b', 64), 'test-ciphertext', 'expired', null, 0, 0, now() - interval '1 day', false),
  ('lemonsqueezy', repeat('c', 64), 'test-ciphertext', 'revoked', null, 0, 0, null, true);

do $$
declare
  first_activation jsonb;
  duplicate_activation jsonb;
  over_limit_activation jsonb;
  expired_activation jsonb;
  revoked_activation jsonb;
  active_count integer;
begin
  first_activation := public.activate_paid_license(repeat('a', 64), repeat('1', 64), null, 'provider');
  if first_activation->>'valid' <> 'true' then raise exception 'valid license activation failed: %', first_activation; end if;

  duplicate_activation := public.activate_paid_license(repeat('a', 64), repeat('1', 64), null, 'database');
  if duplicate_activation->>'valid' <> 'true' or duplicate_activation->>'duplicate' <> 'true' then
    raise exception 'duplicate activation was not idempotent: %', duplicate_activation;
  end if;

  over_limit_activation := public.activate_paid_license(repeat('a', 64), repeat('2', 64), null, 'database');
  if over_limit_activation->>'valid' <> 'false' or over_limit_activation->>'reason' <> 'activation_limit' then
    raise exception 'activation limit was not enforced: %', over_limit_activation;
  end if;

  select count(*) into active_count from public.paid_license_activations where license_id = (first_activation->>'license_id')::uuid and status = 'active';
  if active_count <> 1 then raise exception 'duplicate activation consumed another slot'; end if;

  expired_activation := public.activate_paid_license(repeat('b', 64), repeat('3', 64), null, 'database');
  if expired_activation->>'valid' <> 'false' then raise exception 'expired license activated'; end if;
  revoked_activation := public.activate_paid_license(repeat('c', 64), repeat('4', 64), null, 'database');
  if revoked_activation->>'valid' <> 'false' then raise exception 'revoked license activated'; end if;
end;
$$;

rollback;
