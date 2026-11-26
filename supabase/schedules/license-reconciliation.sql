-- Operator setup: run once after deploying reconcile-license-sync.
-- Create these two Supabase Vault secrets first:
--   myspaces_license_reconcile_url = https://<project-ref>.supabase.co/functions/v1/reconcile-license-sync
--   myspaces_license_reconcile_secret = the same value as LICENSE_RECONCILIATION_SECRET
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

select cron.schedule(
  'myspaces-license-reconciliation',
  '* * * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'myspaces_license_reconcile_url'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-license-reconcile-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'myspaces_license_reconcile_secret')
      ),
      body := '{}'::jsonb
    );
  $job$
);
