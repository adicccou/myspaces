export const ACTIVE_LICENSE_STATUSES = new Set(["active", "inactive", "granted"]);
export const INVALID_LICENSE_STATUSES = new Set(["invalid", "expired", "revoked", "disabled", "refunded"]);

export function isProviderAvailabilityFailure(status) {
  // A provider endpoint may be removed during a shutdown. Unknown keys still
  // fail because only an existing ledger row can use the local fallback.
  return status === 0 || [401, 403, 404, 408, 410, 425, 429].includes(status) || status >= 500;
}

export function providerDecision({ kind, status, expiresAt, disabled = false, now = Date.now() }) {
  if (kind === "unavailable") return { valid: null, reason: "provider_unavailable" };
  if (kind === "invalid") return { valid: false, reason: "provider_invalid" };
  const normalizedStatus = String(status ?? "").toLowerCase();
  if (disabled || INVALID_LICENSE_STATUSES.has(normalizedStatus)) {
    return { valid: false, reason: disabled ? "disabled" : normalizedStatus };
  }
  if (!ACTIVE_LICENSE_STATUSES.has(normalizedStatus)) {
    return { valid: false, reason: "provider_invalid" };
  }
  if (expiresAt && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now)) {
    return { valid: false, reason: "expired" };
  }
  return { valid: true, reason: "provider_valid" };
}

export function ledgerDecision(license, now = Date.now()) {
  if (!license) return { valid: false, reason: "not_found" };
  const status = String(license.status ?? "").toLowerCase();
  if (license.disabled || INVALID_LICENSE_STATUSES.has(status) || !ACTIVE_LICENSE_STATUSES.has(status)) {
    return { valid: false, reason: license.disabled ? "disabled" : status || "unknown_status" };
  }
  if (license.expires_at && (!Number.isFinite(Date.parse(license.expires_at)) || Date.parse(license.expires_at) <= now)) {
    return { valid: false, reason: "expired" };
  }
  return { valid: true, reason: "database_fallback" };
}

export function activationLimitDecision({ limit, baseline = 0, activeInstallations = 0, duplicate = false }) {
  if (duplicate) return { allowed: true, used: Math.max(0, baseline) + Math.max(0, activeInstallations) };
  const used = Math.max(0, baseline) + Math.max(0, activeInstallations);
  return { allowed: limit == null || used < limit, used };
}

export function retryDelaySeconds(attempt) {
  return Math.min(24 * 60 * 60, 60 * 2 ** Math.max(0, Math.min(attempt, 11)));
}
