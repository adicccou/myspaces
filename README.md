# MySpaces

MySpaces saves tab collections locally and synchronizes them across signed-in devices through Supabase.

The main interface opens in the browser side panel. It keeps the existing Space controls and account data while leaving the panel available as tabs are opened and switched.

## Reliable synchronization

The extension keeps local edits in a persistent outbox until Supabase confirms them. It merges concurrent server changes, stores deletion markers so disconnected devices learn about removals, listens for Supabase Realtime changes, and retries failed requests with backoff. Tab changes are captured after a short quiet period, and the current Space is captured before a Space switch. Tab IDs, pinned state, group metadata, tab order, and Space order are preserved across snapshots. Remote snapshots update saved Spaces without rearranging tabs in a window the user is currently working in; selecting a Space restores its latest saved snapshot.

The database changes are additive. They keep the existing `spaces` table and add `space_sync_state`, which records the latest snapshot or deletion marker for each Space, plus a `sort_order` column so dragged Space layouts sync across devices. Existing local account, license, and Space data stays in the same `app-storage` key. Shared writes are serialized and merge independent fields so background tab captures and side-panel edits do not overwrite each other.

### Deploying the database migration

Apply all migrations in `supabase/migrations/` to the Supabase project before publishing the extension update. For example, from a linked Supabase CLI project, run:

```sh
supabase db push
```

The migrations preserve existing Space IDs and tab data. They backfill sync snapshots and Space order, add triggers for later changes, and add compare-and-apply RPCs. The extension retains a compatibility fallback for installations that have not applied the migrations. That fallback is labeled **Auto sync** and does not provide conflict-safe writes, durable deletion propagation, synchronized Space ordering, or immediate realtime updates.

### Paid user and license records

The paid-license registry comprises private service-only `paid_customers`, `paid_purchases`, `paid_subscriptions`, `paid_license_keys`, `paid_license_activations`, `paid_license_validation_events`, `paid_license_sync_jobs`, and `paid_license_email_deliveries` tables. A database trigger records new MySpaces Auth accounts. Polar webhooks project customers, billing events, subscriptions, issued keys, and refund/revocation state into the registry. The key is stored as a SHA-256 lookup hash plus AES-GCM ciphertext. All registry tables deny direct access to `anon` and `authenticated` clients.

The production extension calls `activate-license`. It validates with the license's provider first and synchronizes provider state to Supabase. Network failures, timeouts, rate limits, provider 5xx responses, removed validation endpoints (404/410), and API access/unavailability responses permit fallback only to a known ledger record. A structured rejection, expired, disabled, refunded, or revoked result is synchronized and denied. Unknown keys still fail when a provider is unavailable because no ledger row exists to fall back to. The database RPC serializes activation, enforces the imported activation baseline and limit, and treats repeat activation on the same installation as idempotent. Each installation ID is stored locally and only its SHA-256 hash is sent to Supabase. Provider-unavailable validations are logged and queued for retry; `reconcile-license-sync` validates again and resumes provider-backed state when the provider returns. Supabase must remain reachable for database fallback.

The old `validate-license` boolean-only endpoint now returns HTTP 410 with an update-required response. It could not distinguish provider outages from explicit license rejection or enforce per-installation activation limits, so new clients must use `activate-license`.

To import the legacy Lemon Squeezy license export, use the `licenses` CSV folder supplied by the owner. The importer encrypts keys before insert, hashes them for lookup, deduplicates duplicate export files, skips already recorded keys, and prints no key or customer detail. Run it only after the paid-entitlement, verification-source, and registry migrations are applied and the encryption key matches the one configured in Supabase Edge Functions. Provide `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `LICENSE_KEY_ENCRYPTION_KEY` in the shell environment; do not put them in the repository or command history. The script refuses any Supabase URL other than the configured MySpaces project:

```sh
node scripts/import-legacy-licenses.mjs "/path/to/MySpaces/licenses"
```

Create an encrypted offline snapshot of the complete license registry with `scripts/backup-paid-license-registry.mjs`. Set `LICENSE_REGISTRY_BACKUP_KEY` to a separate base64-encoded 32-byte key and keep it in secure secret storage outside the repository and backup file. Backups are created with owner-only file permissions and never overwrite an existing path. Test a restore against a disposable database first; restore only inserts missing records and requires the paid-registry migrations and referenced Auth users to exist.

```sh
node scripts/backup-paid-license-registry.mjs backup "/secure/path/myspaces-paid-registry-2026-11-26.mspbackup"
node scripts/backup-paid-license-registry.mjs restore "/secure/path/myspaces-paid-registry-2026-11-26.mspbackup"
node scripts/backup-paid-license-registry.mjs restore "/secure/path/myspaces-paid-registry-2026-11-26.mspbackup" --apply
```

The restore command is read-only unless `--apply` is present. Verify Supabase's managed backup/PITR settings separately in the dashboard; this utility is an encrypted export/import mechanism, not a hosted backup scheduler.

The importer preserves license status, disabled/expiry, activation limit and usage, provider IDs, email, plan metadata, and raw non-key CSV fields. It stores provider license creation dates as license dates; the supplied exports do not provide verified per-order purchase timestamps or amounts. Customer exports include available order/subscription/revenue aggregates. The duplicate source files are deduplicated by normalized email and key hash. Use `--dry-run` to check aggregate import counts without database writes.

Apply the migration and deploy the functions:

```sh
supabase db push
supabase functions deploy record-license
supabase functions deploy polar-webhook --no-verify-jwt
supabase functions deploy purchase-license --no-verify-jwt
supabase functions deploy validate-license --no-verify-jwt
supabase functions deploy activate-license --no-verify-jwt
supabase functions deploy reconcile-license-sync --no-verify-jwt
```

Configure `LICENSE_RECONCILIATION_SECRET` as an Edge Function secret. Create Supabase Vault secrets for the reconciliation function URL and the same secret, then run `supabase/schedules/license-reconciliation.sql` once to schedule retries every minute. Supabase Cron/Net availability and provider-side configuration must be verified in the target project.

Apply the migrations, including `20261124000000_paid_license_email_deliveries.sql`, before deploying the updated webhook. Configure these Edge Function secrets without printing their values: `POLAR_ACCESS_TOKEN` (with `license_keys:read`), `RESEND_API_KEY`, and `LICENSE_EMAIL_FROM` (a verified sender address). Production defaults to `https://api.polar.sh` and the live organization/benefit IDs in `wxt.config.ts`. For sandbox testing, use an isolated Supabase project and sender with `POLAR_API_BASE_URL=https://sandbox-api.polar.sh`, `POLAR_ORGANIZATION_ID=9d018324-0c79-4975-9b1b-2e4a77b76939`, and `POLAR_LICENSE_BENEFIT_ID=11c90b66-cfed-46f2-9067-9fbff020cf55`; never route sandbox grants into the production ledger. The existing `LICENSE_KEY_ENCRYPTION_KEY`, `POLAR_WEBHOOK_SECRET`, and Supabase service configuration are also required.

Before deployment, set the following Edge Function secrets in the Supabase Dashboard or with `supabase secrets set`:

- `LICENSE_KEY_ENCRYPTION_KEY`: base64-encoded 32-byte random key material. Keep a secure backup; existing encrypted keys cannot be recovered without it.
- `POLAR_WEBHOOK_SECRET`: the signing secret from the Polar webhook endpoint.

Create a Polar webhook pointing to `https://ehuthmhjbeasojutvkef.supabase.co/functions/v1/polar-webhook`, using raw format and the order/subscription events listed in `supabase/functions/polar-webhook/index.ts`, plus `benefit_grant.created` for license delivery. The webhook secret is generated by Polar. Set `POLAR_ACCESS_TOKEN` with `checkouts:read` and `license_keys:read`, `LICENSE_KEY_ENCRYPTION_KEY`, `RESEND_API_KEY`, and a verified `LICENSE_EMAIL_FROM` sender before deploying.

The public site uses a Polar `checkout_id` success URL. Its `purchase-license` Edge Function verifies that the checkout succeeded for the MySpaces lifetime-license benefit, retrieves only that customer's granted key, persists the purchase/customer/encrypted license record, and then returns the key to the buyer page. The page removes the checkout ID from browser history before calling the function. For sandbox testing, set the sandbox checkout success URL with `polar_environment=sandbox` and configure a separate `POLAR_SANDBOX_ACCESS_TOKEN`; never route sandbox data into production storage. The Polar webhook independently records purchases, saves the key, and emails the key using Resend. Set the production checkout success URL to `https://myspaces.app/?checkout_id={CHECKOUT_ID}`. Existing Lemon Squeezy buyers can enter their current key in the updated extension, which validates it with Lemon Squeezy and synchronizes it into the same ledger. Supabase Auth accounts alone do not identify who paid, so accounts must not be treated as paid without verified provider data.

## Development

```sh
pnpm install
pnpm dev
pnpm test:licenses
```

Build the Chrome extension with `pnpm build`.
