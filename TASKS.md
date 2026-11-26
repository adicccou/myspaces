# Task Handoff

Update this list when work starts, finishes, becomes blocked, or reveals a new follow-up. Provider-side tasks stay open until verified in the provider dashboard or CLI against the intended project.

## Current

- [x] Apply the three paid-license registry migrations in production Supabase. Dashboard verification on 2026-11-26 confirmed the registry schema.
- [x] Deploy production Edge Functions `record-license`, `polar-webhook`, `purchase-license`, `validate-license`, `activate-license`, and `reconcile-license-sync` on 2026-11-27. Supabase CLI listed all six as ACTIVE; activation/reconciliation were redeployed after treating removed-provider HTTP 404 as unavailable.
- [x] Configure the encryption and reconciliation secrets, install the Vault/Cron/Net job `myspaces-license-reconciliation` at one-minute intervals, and verify it is active in production on 2026-11-27. A temporary scoped Supabase token used for this work was revoked afterward.
- [x] Import the supplied Lemon Squeezy exports into production on 2026-11-27: 7 customer records, 8 unique license records, and 8 order references. A follow-up query verified encrypted license material, RLS enabled on all eight paid-registry tables, and one imported license linked to the owner Auth account. Source exports do not contain verified per-order purchase dates or amounts.
- [x] Activate the owner's imported license through the production `activate-license` endpoint on 2026-11-27. The endpoint returned valid/provider; a follow-up database query confirmed one owner license row, recent provider verification, and one activation record.
- [x] Replace the Canary `MySpaces Test` profile's Polar Sandbox key with the owner's imported license on 2026-11-27. Google sign-in completed, MySpaces displayed “License activated successfully,” and the signed-in profile showed eight existing Spaces (above the free three-Space limit) with sync status “Up to date.” No Space was added or modified during this check.
- [ ] Configure `RESEND_API_KEY` and a verified `LICENSE_EMAIL_FROM`, confirm the Polar `benefit_grant.created` webhook subscription, and run a sandbox checkout to verify post-checkout key display and email delivery. Those email secrets were absent from production Edge Function secrets on 2026-11-27; do not claim email delivery is live.
- [ ] Verify Supabase backup/PITR retention and securely back up `LICENSE_KEY_ENCRYPTION_KEY` outside the repository. Encrypted keys are unrecoverable without that key; Supabase retention/backup state is provider-side and not verified here.
- [ ] Configure recurring encrypted registry snapshots outside the repository, store `LICENSE_REGISTRY_BACKUP_KEY` in a separate secure location, and rehearse restore in a disposable project. The local backup utility is manual; it does not schedule or verify Supabase PITR.
- [ ] Run provider outage, explicit invalid/revoked, recovery synchronization, webhook retry, and purchase return-flow regression checks against a sandbox environment. Production has not been subjected to provider outage simulation or a new purchase.
- [ ] Check live Polar payment eligibility and production checkout from the Polar dashboard before advertising new purchases. The last recorded dashboard check on 2026-11-24 showed payment access denied; current payment status has not been rechecked.
- [x] Configure the Polar Sandbox checkout link success URL with `polar_environment=sandbox`; saved in the Polar dashboard on 2026-11-24. The buyer return page still needs deployment and end-to-end verification.
- [ ] Verify whether MySpaces package `1.3.12` is submitted or published for Chrome and Firefox. Local output archives are not proof of store release.
- [x] Complete local regression checks on 2026-11-27: all 6 Node license tests passed and `pnpm compile` passed after the 404 outage-classification change. The production endpoint and ledger were checked directly as described above.
- [x] Load and test the local extension in Chrome Canary's `MySpaces Test` profile. Owner-license activation and paid UI state were confirmed; the profile's existing Spaces were left unchanged.

## Completed

- [x] Establish repository memory files and maintenance instructions. Completed 2026-11-24; current source, README, package configuration, Supabase schema/functions, and recent history were reviewed. No code or provider settings were changed.
- [x] Confirm the Polar Sandbox test payment and lifetime license for the test customer: Polar showed a succeeded $12.99 order and granted non-expiring key; Canary activation unlocked a fourth Space. Email delivery was not found/verified, and sandbox keys are deliberately excluded from the production ledger.
