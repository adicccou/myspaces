# MySpaces Project Guide

## Product

MySpaces is a browser tab and Space manager. Its main UI runs in a browser side panel; the toolbar can also be configured to open a dropdown. Users can create and organize named Spaces, restore a Space into a window, and optionally sign in with Google to sync Spaces across devices. A paid license unlocks the paid entitlement.

The checked-in package is version `1.3.12` (`package.json`). This identifies the workspace package only; it does not establish that a Chrome Web Store or Firefox add-on release is live.

## Architecture map

- `wxt.config.ts` defines the extension manifest, browser permissions, Supabase/Polar/Lemon Squeezy host access, OAuth extension IDs, and the Firefox-specific build flag.
- `entrypoints/background.ts` owns browser events, tab capture and restoration, Space switching, authentication messages, and background synchronization.
- `entrypoints/sidepanel/` contains the React side panel, Zustand persisted app store, listeners, Space management, settings, license UI, and account UI. `entrypoints/dropdown/` is the alternate toolbar UI.
- `utils/space.ts`, `utils/tab.ts`, `utils/space-tabs.ts`, `utils/space-sync.ts` implement Space operations, browser tab snapshots, merge behavior, and remote synchronization.
- `utils/app-storage.ts` and `utils/storage.ts` serialize and merge local writes in the `app-storage` browser-storage record.
- `utils/auth.ts` completes Google OAuth in the background extension context. `utils/supabase.ts` configures the Supabase client with browser-local token storage.
- `utils/license-key.ts` handles direct provider validation for the isolated Polar sandbox build. Production license entry runs through the background `activate-paid-license` message and the `activate-license` Edge Function.
- `wxt.config.ts` supports an explicit `MYSPACES_POLAR_ENV=sandbox` build for Polar sandbox checkout and license validation. Sandbox builds show a test-only warning and skip the production Supabase paid-license ledger.
- `supabase/migrations/` contains additive Space sync and paid-registry schema changes. The license schema records customer, purchase, subscription, activation, validation, and reconciliation state. `activate-license` validates online first, synchronizes valid/explicit-invalid results, and uses the private ledger only for provider outages. Its SQL RPC enforces expiry, status, per-installation idempotency, and activation limits.
- `supabase/functions/reconcile-license-sync/` retries provider synchronization with capped backoff. `supabase/schedules/license-reconciliation.sql` is a one-time operator schedule requiring Supabase Vault, Cron, and Net setup.
- `supabase/functions/validate-license/` is retained as an upgrade-required 410 response because the former boolean-only fallback could not distinguish outages from explicit rejection or enforce installation limits.
- `supabase/functions/polar-webhook/` stores verified Polar billing/subscription/customer events, records the issued lifetime key encrypted, sends it by email, and records refund/revocation state.
- `scripts/import-legacy-licenses.mjs` imports Lemon Squeezy customer and license CSVs into the private ledger using runtime-only service-role and encryption environment variables. It hashes/deduplicates keys, encrypts key material, preserves source metadata, and never prints keys or customer details. The exports do not prove per-order purchase amounts or purchase dates.
- `scripts/backup-paid-license-registry.mjs` creates an authenticated-encrypted offline registry snapshot and can preflight or restore missing rows. It uses a separate backup encryption key and does not replace Supabase-managed PITR/backups.
- `../myspaces-website/` is the separate public marketing site. Its pricing CTA uses the Polar lifetime checkout. The root success view accepts Polar's `checkout_id`, removes it from browser history, then calls the `purchase-license` Edge Function to verify the succeeded checkout and return only that customer's granted lifetime key.
- `README.md` is the operator guide for sync migrations and paid-user/license records.

## Data and sync model

- Space state is persisted locally first by Zustand in browser storage. Local writes are locked and merged so side-panel and background updates do not blindly replace one another.
- Signed-in sync is scoped to the authenticated Supabase user. A durable outbox, concurrent-change merge, deletion markers, Realtime refresh, and retry behavior are implemented in `utils/space-sync.ts` and `entrypoints/background.ts`.
- The sync code falls back to legacy `spaces` table reads/writes if the additive sync schema is missing. The fallback is less durable; see `README.md`.
- Space IDs and existing local Space data are intended to survive schema upgrades. Treat migrations as additive unless an explicitly approved data migration says otherwise.
- Paid customer, purchase, subscription, key, activation, validation, retry, and email-delivery records are service-role-only with RLS enabled and direct `anon`/`authenticated` grants revoked. Keys are AES-GCM encrypted at rest and indexed by SHA-256 hash.
- `paid_license_email_deliveries` is a service-role-only audit table keyed by Polar benefit grant. The webhook uses a Resend idempotency key to avoid duplicate email on webhook retries. Email delivery requires Polar `license_keys:read`, a verified Resend sender, and the encryption secret.

## Development and release commands

Requires Node/pnpm dependencies from `package.json` and configured local extension environment values. Do not expose local `.env` values.

```sh
pnpm install
pnpm dev                 # Chromium development
pnpm dev:firefox
pnpm build               # Chromium production bundle
pnpm build:polar-sandbox # Chromium Polar sandbox test bundle
pnpm build:firefox
pnpm zip
pnpm zip:polar-sandbox   # Polar sandbox test package; do not distribute as production
pnpm zip:firefox
pnpm compile             # TypeScript no-emit check
```

`pnpm test:licenses` runs Node regression checks for CSV import normalization/deduplication, status decisions, expiry, activation limits, and retry backoff. `supabase/tests/paid_license_activation_test.sql` covers the database RPC's activation and duplicate behavior when run against a disposable migrated Supabase database. Supabase migrations, cron scheduling, Edge Function deployment, and CSV import are provider-side operations; follow `README.md` and verify the target project before claiming production deployment.

## External state not established by this repository

The repository contains deployment instructions, product and provider identifiers, and webhook code. It does not prove which Supabase migrations/functions/secrets/webhook settings are currently deployed, whether paid purchase records are complete, or whether either extension store has published version `1.3.12`. Confirm those states from the provider before documenting them as complete.

## Production checkpoint — 2026-11-27

Verified in the signed-in MySpaces production Supabase project: the three paid-registry migrations are applied; `record-license`, `polar-webhook`, `purchase-license`, `validate-license`, `activate-license`, and `reconcile-license-sync` are ACTIVE; all eight paid-registry tables have RLS enabled; 7 customer records, 8 unique imported legacy licenses, and 8 order references are present; and the one-minute Vault/Cron/Net reconciliation job is active. The owner license returned valid/provider from `activate-license`, and a database query confirmed one recent verification and one activation. Canary then displayed “License activated successfully” for the owner key; the signed-in profile had eight existing Spaces and sync was up to date. Production email secrets were absent, and Polar live payment eligibility, provider-outage fallback, Supabase PITR, and store release state remain unverified. See `TASKS.md` for open checks.
