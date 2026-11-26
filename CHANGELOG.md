# Changelog

## 2026-11-27 — Production license registry deployed and populated

- Deployed six production license Edge Functions and verified each as ACTIVE in the MySpaces Supabase project.
- Imported 7 customer records, 8 unique Lemon Squeezy license records, and 8 order references. Database checks confirmed encrypted key storage, RLS on all eight paid-registry tables, and one owner license linked to the owner's Auth account.
- Installed and verified the one-minute Vault/Cron/Net reconciliation job. Configured the registry encryption and reconciliation secrets. Revoked the temporary scoped Supabase access token after deployment.
- Activated the owner's imported license through the production endpoint. It returned valid/provider; a follow-up query confirmed recent provider verification and one activation record.
- Classified provider HTTP 404 as unavailable so a removed validation endpoint may use a known valid registry record; unknown keys and explicit invalid/revoked states remain denied. Six license regression tests and `pnpm compile` passed.
- Replaced the separate Canary Polar Sandbox key with the owner's imported key. Google sign-in completed, MySpaces displayed “License activated successfully,” and the profile showed eight existing Spaces with sync “Up to date”; no Space was modified. Production email delivery remains unconfigured because `RESEND_API_KEY` and verified `LICENSE_EMAIL_FROM` were absent. A new purchase, provider-outage simulation, live Polar payment availability, Supabase PITR, and store publication were not verified.

## 2026-11-26 — Durable license registry and provider outage recovery

- Added customer, subscription, activation, validation-event, and provider-reconciliation records with a database account-registration trigger and a locked SQL activation RPC.
- Added production `activate-license`: provider results are synchronized; fallback is limited to provider availability failures, while explicit invalid/expired/disabled/revoked/refunded states are denied. The activation RPC tracks hashed installation IDs, prevents duplicate slots, and enforces activation limits.
- Routed production extension license activation through the new endpoint and persistently assigned each installation an opaque UUID. Preserved the Polar Sandbox direct-validation route.
- Changed the former key-only `validate-license` fallback to an upgrade-required response because it could bypass explicit provider rejection and could not enforce activation limits.
- Extended the Polar webhook projection for customer/subscription updates, license grants, refunds, and grant revocation. Added a reconciliation worker and Vault/Cron/Net schedule template for retrying provider synchronization.
- Expanded the Lemon Squeezy CSV importer to retain customer aggregates and license metadata, encrypt keys, deduplicate repeated exports, and avoid logging personal data or keys. Purchase dates/amounts remain unavailable where the supplied exports did not include them.
- Added Node regression tests and a SQL activation RPC test. Migration, deployment, reconciliation scheduling, CSV import, and provider outage testing are not live-verified from this workspace.
- Added an encrypted registry backup and restore utility using a separate 32-byte key; restore is preflight-only unless `--apply` is specified and inserts only missing rows. Supabase managed PITR/backup settings remain a provider-side task.
- Applied the three paid-license registry and delivery-audit migrations to the production Supabase project through its signed-in SQL Editor on 2026-11-26. The dashboard reported success and a follow-up query confirmed new registry columns. Edge Function deployment, secrets, schedule, CSV import, and runtime validation remain pending.
- Built the production Chrome package at version `1.3.12`, saved the ZIP and unpacked build under `/Users/adi/Desktop/MySpaces 1.3.12 Chrome 2026-11-26/`, and loaded it in Chrome Canary's `MySpaces Test` profile. The extension loaded and the side panel opened. The profile already held a Polar Sandbox test license; no owner legacy key was submitted, so this was not a license activation test. The owner license export has two matching duplicate rows marked active and not disabled; provider validation and database import remain pending.
- Local verification passed: 6 license/import policy tests, TypeScript compile, production and sandbox extension builds, Edge Function TypeScript syntax transpilation, and a read-only import preflight (7 customers, 8 licenses, 8 order references). Database SQL tests and live deployment/import remain pending provider access.

## 2026-11-26 — Provider-independent license backup

- Added a public, no-store Supabase function that receives a submitted key, hashes it, and returns only whether an active, unexpired private-ledger record exists. The extension checks this after provider validation does not succeed.
- Updated provider checks so a failed Polar response does not prevent the existing Lemon Squeezy compatibility check.
- Added a duplicate-safe importer for Lemon Squeezy license CSV exports. It encrypts keys at import and emits only aggregate counts. The supplied export folder has 8 unique non-empty keys across duplicate CSV copies.
- Added a migration that records whether a license row came from a provider validation or a legacy export. Local changes are not deployed. The Supabase CLI is not installed and this shell has no Supabase service-role or license-encryption environment variables, so the export has not been imported and the live fallback is not yet available.

## 2026-11-24

- Added a server-verified Polar checkout return endpoint and buyer key display flow, and hardened the Polar license grant webhook lookup and email delivery path. These changes are local and build-checked; they are not deployed. Production delivery remains blocked until the correct Supabase project is accessible/configured and Polar restores payment access.

## 2026-11-24 — Persistent project memory established

- Added a repository handoff and documentation workflow in `AGENTS.md`.
- Documented the current architecture, data model, durable implementation contracts, and verified open operational questions in the project memory files.
- This is the first repository changelog entry; earlier product history was not reconstructed from incomplete evidence.

## 2026-11-24 — Polar sandbox build support

- Added explicit `pnpm build:polar-sandbox` and `pnpm zip:polar-sandbox` commands. The sandbox build points checkout and license validation at Polar Sandbox, displays a test-mode notice, and skips recording sandbox keys in production Supabase.
- Verified the sandbox build and TypeScript compile. Reviewed the hosted sandbox checkout page: MySpaces Lifetime Pro is shown at $12.99 with Polar's notice that sandbox payments are not processed. No checkout was submitted and no license key was issued in this run.
- Built the default production-configured Chrome package and saved it to `/Users/adi/Desktop/myspaces-1.3.12-chrome.zip` (package version 1.3.12). This is a local archive, not a store publication.
- Saved a separate unpacked sandbox bundle to `/Users/adi/Desktop/myspaces-polar-sandbox-test-1.3.12` for isolated-profile testing; restored `.output/chrome-mv3` to the production configuration afterward.
- Full Canary in-extension purchase/license testing remains open: Canary is signed into an account with an existing paid key, and this run did not replace or remove its stored data. Use a separate test profile before completing checkout and validating the issued key.
- Later verification used a separate signed-out Canary profile named `MySpaces Test`. The 1.3.12 sandbox build loaded; three spaces were allowed, a fourth was gated before license activation, and the Polar Sandbox key activated successfully and allowed a fourth space. Polar shows a succeeded $12.99 sandbox payment and granted, never-expiring lifetime license. No license email was found in Gmail. Sandbox keys are intentionally excluded from production Supabase; no staging Supabase ledger was available to verify writes.
- Updated the Polar Sandbox checkout link success URL to include `polar_environment=sandbox`. The production website build and deployment are still pending, so the return-page UX and buyer email/database delivery are not confirmed.
- Supabase dashboard verification is also open: the signed-in organization did not include the configured MySpaces project and reported no access to its project reference. No database records or secrets were inspected.

## 2026-11-24 — License delivery follow-up

- Confirmed a Polar Sandbox $12.99 order and granted lifetime license for the test customer. The key existed in Polar, but no buyer email was found; email delivery, database persistence, and extension activation were not verified.
- Added a buyer-specific Polar success view to the separate `myspaces-website` repository. It reads the checkout customer session token from the return URL, removes query credentials from browser history, and retrieves granted keys from Polar's customer portal API.
- Updated `polar-webhook` to handle `benefit_grant.created`, save the issued key hash and AES-GCM ciphertext to the private ledger, and send the key and activation steps via Resend with an idempotency key. Added a private delivery-audit table migration.
- Deployment, provider secrets, verified email sender, Polar webhook event configuration, and full sandbox/browser verification remain open in `TASKS.md`.
- The extension TypeScript compile and Polar sandbox bundle build passed. The site production build was blocked by local Rollup native-module loading and pnpm's ignored dependency build-script policy; the Edge Function received a TypeScript syntax check but no Deno/runtime or webhook verification.

## 2026-11-24 — Buyer license retrieval path

- Replaced the public Lifetime pricing link to Lemon Squeezy with the existing Polar production checkout link, while leaving Lemon Squeezy license validation in place for prior customers.
- Added `purchase-license`, a server-side Polar checkout verifier that requires a succeeded checkout in the MySpaces organization with the lifetime license benefit, then returns only the matching customer's granted key. The production path also records the purchase and AES-GCM encrypted key in the private ledger when the configured service key and encryption key are present.
- Updated the site success view to submit `checkout_id` to that function and removed the checkout token from browser history before the request. The old implementation expected a `customer_session_token` on the hosted-checkout redirect; Polar's documented hosted-link return only guarantees `checkout_id`.
- Local deployment and browser verification remain open. The `purchase-license` function needs Polar `checkouts:read` and `license_keys:read` access; email still depends on the separate configured webhook and Resend sender.
