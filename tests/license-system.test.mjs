import test from "node:test";
import assert from "node:assert/strict";
import { createImportPlan, parseCsv } from "../scripts/license-import-core.mjs";
import { activationLimitDecision, isProviderAvailabilityFailure, ledgerDecision, providerDecision, retryDelaySeconds } from "../supabase/functions/_shared/license-policy.mjs";

test("CSV parser preserves commas, escaped quotes, and embedded newlines", () => {
  assert.deepEqual(parseCsv('email,note\nuser@example.com,"hello, ""world""\nagain"\n'), [
    { email: "user@example.com", note: 'hello, "world"\nagain' },
  ]);
});

test("import plan normalizes customers and deduplicates licenses without copying keys into source metadata", () => {
  const customers = [
    { email: " User@Example.com ", name: "A", orders_count: "1" },
    { email: "user@example.com", name: "A", orders_count: "1" },
  ];
  const licenses = [
    { key: "secret-one", user_email: "User@Example.com", id: "L1", order_id: "O1", status: "inactive", activation_limit: "2", instances_count: "1", created_at: "2026-01-02", purchase_date: "2026-01-01", variant_name: "Lifetime" },
    { key: "secret-one", user_email: "User@Example.com", id: "L1", order_id: "O1", status: "active", activation_limit: "2", instances_count: "1", created_at: "2026-01-02", purchase_date: "2026-01-01", variant_name: "Lifetime" },
  ];
  const plan = createImportPlan(customers, licenses);
  assert.equal(plan.customers.length, 1);
  assert.equal(plan.customers[0].email, "user@example.com");
  assert.equal(plan.licenses.length, 1);
  assert.equal(plan.licenses[0].status, "active");
  assert.equal(plan.licenses[0].activationLimit, 2);
  assert.equal("key" in plan.licenses[0].sourceData, false);
  assert.equal(plan.purchases[0].licenseCreatedDates[0], "2026-01-02");
  assert.equal(plan.purchases[0].purchaseDates[0], "2026-01-01");
  assert.equal(plan.licenses[0].planName, "Lifetime");
});

test("blank activation limits mean unlimited and invalid values are not treated as unlimited", () => {
  assert.equal(createImportPlan([], [{ key: "unlimited", activation_limit: "  " }]).licenses[0].activationLimit, null);
  assert.throws(() => createImportPlan([], [{ key: "bad", activation_limit: "not-a-number" }]), /invalid activation limit/);
});

test("provider outage permits a known valid ledger license, but explicit rejection never does", () => {
  const known = { status: "inactive", expires_at: null, disabled: false };
  assert.equal(providerDecision({ kind: "unavailable" }).valid, null);
  assert.equal(ledgerDecision(known).valid, true);
  for (const status of ["invalid", "expired", "revoked", "disabled", "refunded"]) {
    assert.equal(ledgerDecision({ ...known, status }).valid, false, status);
  }
  assert.equal(ledgerDecision({ ...known, expires_at: "2000-01-01T00:00:00Z" }).reason, "expired");
  assert.equal(providerDecision({ kind: "response", status: "inactive" }).valid, true);
  assert.equal(providerDecision({ kind: "response", status: "revoked" }).valid, false);
  for (const status of [0, 401, 403, 404, 408, 410, 425, 429, 500, 503]) assert.equal(isProviderAvailabilityFailure(status), true, String(status));
  for (const status of [200, 422]) assert.equal(isProviderAvailabilityFailure(status), false, String(status));
});

test("activation limits permit duplicate installations without consuming a second slot", () => {
  assert.deepEqual(activationLimitDecision({ limit: 1, baseline: 0, activeInstallations: 1, duplicate: true }), { allowed: true, used: 1 });
  assert.deepEqual(activationLimitDecision({ limit: 1, baseline: 0, activeInstallations: 1 }), { allowed: false, used: 1 });
  assert.equal(activationLimitDecision({ limit: null, activeInstallations: 200 }).allowed, true);
});

test("provider recovery retries use capped exponential backoff", () => {
  assert.equal(retryDelaySeconds(0), 60);
  assert.equal(retryDelaySeconds(3), 480);
  assert.equal(retryDelaySeconds(99), 86400);
});
