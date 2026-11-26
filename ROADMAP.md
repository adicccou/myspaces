# Roadmap

This is a short list of evidence-based follow-ups, not a promise or approval to change product scope. Recheck `TASKS.md` and provider state before acting.

## Priority 1 — Finish license email delivery and purchase UX

Production functions, registry, and reconciliation schedule are deployed. `RESEND_API_KEY` and a verified `LICENSE_EMAIL_FROM` sender were absent from production Edge Function secrets on 2026-11-27, so automatic purchase email is not operationally verified. Configure them, confirm Polar's grant webhook, and test checkout return plus email in sandbox before describing purchase delivery as complete.

## Priority 2 — Verify outage recovery and independent backups

Production now has six active license functions, 7 imported customer records, 8 encrypted legacy license records, and an active one-minute reconciliation job. The owner's imported key activated through the provider and was recorded. Still test outage/recovery and explicit invalid/revoked decisions in an isolated environment, verify Supabase PITR, and escrow the key-encryption material securely. Supabase must remain reachable for fallback.

## Priority 3 — Confirm release state for version 1.3.12

`package.json` is version `1.3.12` and local `.output` contains Chrome and Firefox archives. Those facts do not establish store submission or publication. Verify release status in the relevant store dashboards before updating release records or announcing availability.

## Priority 4 — Preserve migration compatibility

Before changing sync tables or RPCs, check installed-client compatibility and the documented legacy fallback. If compatibility support is retired, first verify migration uptake and define a safe rollout.

## Priority 5 — Complete isolated Polar sandbox E2E coverage

The explicit sandbox build mode is implemented. Complete its first-purchase and license-activation flow in a separate browser profile so an existing paid user's local key and account state are not changed. Supabase verification also needs access to the project reference configured in the extension. Consider automating this flow in a disposable profile if the browser/payment provider supports reliable sandbox fixtures.
