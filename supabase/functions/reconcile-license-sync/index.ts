import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isProviderAvailabilityFailure, providerDecision, retryDelaySeconds } from "../_shared/license-policy.mjs";

const POLAR_ORGANIZATION_ID = "6fe96b95-73e6-4233-918f-224f00406464";
const POLAR_BENEFIT_ID = "2addf068-928f-4c56-b7ed-83372e7df5a1";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

async function decryptLicenseKey(ciphertext: string): Promise<string> {
  const [version, ivPart, encryptedPart] = ciphertext.split(".");
  if (version !== "v1" || !ivPart || !encryptedPart) throw new Error("unsupported_ciphertext");
  const secret = Deno.env.get("LICENSE_KEY_ENCRYPTION_KEY");
  if (!secret) throw new Error("encryption_key_not_configured");
  const raw = Uint8Array.from(atob(secret), (character) => character.charCodeAt(0));
  if (raw.length !== 32) throw new Error("invalid_encryption_key");
  const packed = Uint8Array.from(atob(encryptedPart), (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: Uint8Array.from(atob(ivPart), (character) => character.charCodeAt(0)),
  }, key, packed);
  return new TextDecoder().decode(clear);
}

async function validate(provider: string, licenseKey: string) {
  const url = provider === "polar"
    ? "https://api.polar.sh/v1/customer-portal/license-keys/validate"
    : "https://api.lemonsqueezy.com/v1/licenses/validate";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": provider === "polar" ? "application/json" : "application/x-www-form-urlencoded" },
      body: provider === "polar"
        ? JSON.stringify({ key: licenseKey, organization_id: POLAR_ORGANIZATION_ID, benefit_id: POLAR_BENEFIT_ID })
        : new URLSearchParams({ license_key: licenseKey }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (isProviderAvailabilityFailure(response.status)) return { kind: "unavailable" as const, statusCode: response.status };
    if (!response.ok) return { kind: "invalid" as const, statusCode: response.status, reason: "provider_invalid" };
    const data = await response.json();
    const license = provider === "polar" ? data : data.license_key ?? {};
    const decision = providerDecision({
      kind: "response", status: provider === "polar" ? data.status : license.status,
      expiresAt: license.expires_at,
      disabled: provider === "polar" ? data.benefit_id !== POLAR_BENEFIT_ID : Boolean(license.disabled),
    });
    const valid = provider === "polar" ? decision.valid : Boolean(data.valid) && decision.valid;
    return valid
      ? { kind: "valid" as const, statusCode: response.status, decision, data, license }
      : { kind: "invalid" as const, statusCode: response.status, reason: decision.reason, data, license };
  } catch {
    return { kind: "unavailable" as const };
  }
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const configuredSecret = Deno.env.get("LICENSE_RECONCILIATION_SECRET");
  if (!configuredSecret || request.headers.get("x-license-reconcile-secret") !== configuredSecret) {
    return json({ error: "Unauthorized" }, 401);
  }
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "Registry unavailable" }, 503);
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: jobs, error } = await admin.rpc("claim_paid_license_sync_jobs", { p_limit: 50 });
  if (error) {
    console.error("Could not claim license reconciliation jobs", error.code ?? "database error");
    return json({ error: "Could not claim jobs" }, 503);
  }
  let completed = 0;
  let retried = 0;
  for (const job of jobs ?? []) {
    const { data: license, error: licenseError } = await admin.from("paid_license_keys")
      .select("*").eq("id", job.license_id).maybeSingle();
    if (licenseError || !license) {
      await admin.from("paid_license_sync_jobs").update({ status: "complete", last_error: "license_record_unavailable", updated_at: new Date().toISOString() }).eq("id", job.id);
      continue;
    }
    try {
      const key = await decryptLicenseKey(license.key_ciphertext);
      const result = await validate(license.provider, key);
      const { error: logError } = await admin.from("paid_license_validation_events").insert({
        license_id: license.id, provider: license.provider,
        result: result.kind === "valid" ? "provider_valid" : result.kind === "invalid" ? "provider_invalid" : "provider_unavailable",
        reason: result.kind === "unavailable" ? "provider_unavailable" : result.kind === "valid" ? "reconciled" : result.reason,
        provider_status_code: result.statusCode ?? null,
        request_id: job.id,
      });
      if (logError) throw new Error("validation_event_write_failed");
      if (result.kind === "valid") {
        const providerLicense = result.license;
        const providerMeta = result.data.meta ?? {};
        const syncFields = license.provider === "polar" ? {
          provider_license_id: result.data.id ?? license.provider_license_id,
          provider_customer_id: result.data.customer_id ?? license.provider_customer_id,
          product_id: result.data.product_id ?? result.data.product?.id ?? license.product_id,
          product_name: result.data.product?.name ?? license.product_name,
          activation_limit: result.data.limit_activations ?? null,
          instances_count: Number(result.data.usage ?? license.instances_count ?? 0),
          activation_count_baseline: Number(result.data.usage ?? license.activation_count_baseline ?? 0),
          status: "active",
          disabled: false,
          expires_at: providerLicense.expires_at ?? null,
          source_data: {
            provider_status: providerLicense.status ?? null,
            benefit_id: result.data.benefit_id ?? null,
            usage: result.data.usage ?? null,
            limit_activations: result.data.limit_activations ?? null,
          },
        } : {
          provider_license_id: providerLicense.id == null ? license.provider_license_id : String(providerLicense.id),
          provider_customer_id: providerMeta.customer_id == null ? license.provider_customer_id : String(providerMeta.customer_id),
          provider_order_id: providerMeta.order_id == null ? license.provider_order_id : String(providerMeta.order_id),
          provider_order_item_id: providerMeta.order_item_id == null ? license.provider_order_item_id : String(providerMeta.order_item_id),
          customer_email: providerMeta.customer_email ?? license.customer_email,
          product_id: providerMeta.product_id == null ? license.product_id : String(providerMeta.product_id),
          product_name: providerMeta.product_name ?? license.product_name,
          variant_id: providerMeta.variant_id == null ? license.variant_id : String(providerMeta.variant_id),
          variant_name: providerMeta.variant_name ?? license.variant_name,
          plan_name: providerMeta.variant_name ?? providerMeta.product_name ?? license.plan_name,
          activation_limit: providerLicense.activation_limit ?? null,
          instances_count: Number(providerLicense.activation_usage ?? license.instances_count ?? 0),
          activation_count_baseline: Number(providerLicense.activation_usage ?? license.activation_count_baseline ?? 0),
          provider_created_at: providerLicense.created_at ?? license.provider_created_at,
          status: "active",
          disabled: false,
          expires_at: providerLicense.expires_at ?? null,
          source_data: {
            provider_status: providerLicense.status ?? null,
            activation_usage: providerLicense.activation_usage ?? null,
            activation_limit: providerLicense.activation_limit ?? null,
          },
        };
        const { error: saveError } = await admin.from("paid_license_keys").update({
          ...syncFields,
          status: "active", disabled: false,
          last_verified_at: new Date().toISOString(), last_provider_sync_at: new Date().toISOString(),
          verification_source: "provider", updated_at: new Date().toISOString(),
        }).eq("id", license.id);
        if (saveError) throw new Error("license_sync_write_failed");
        const { error: completeError } = await admin.from("paid_license_sync_jobs").update({ status: "complete", last_error: null, updated_at: new Date().toISOString() }).eq("id", job.id);
        if (completeError) throw new Error("sync_job_complete_failed");
        completed += 1;
      } else if (result.kind === "invalid") {
        const status = ["expired", "disabled", "revoked"].includes(result.reason ?? "") ? result.reason : "invalid";
        const { error: saveError } = await admin.from("paid_license_keys").update({
          status, disabled: ["disabled", "revoked"].includes(status), last_provider_sync_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).eq("id", license.id);
        if (saveError) throw new Error("license_sync_write_failed");
        const { error: completeError } = await admin.from("paid_license_sync_jobs").update({ status: "complete", last_error: "provider_explicitly_rejected", updated_at: new Date().toISOString() }).eq("id", job.id);
        if (completeError) throw new Error("sync_job_complete_failed");
        completed += 1;
      } else {
        throw new Error(`provider_unavailable_${result.statusCode ?? "network"}`);
      }
    } catch (failure) {
      const delay = retryDelaySeconds(Number(job.attempts ?? 1));
      const { error: retryError } = await admin.from("paid_license_sync_jobs").update({
        status: "pending", next_attempt_at: new Date(Date.now() + delay * 1000).toISOString(),
        last_error: failure instanceof Error ? failure.message.slice(0, 120) : "reconciliation_failed",
        updated_at: new Date().toISOString(),
      }).eq("id", job.id);
      if (retryError) console.error("Could not reschedule license reconciliation job", retryError.code ?? "database error");
      retried += 1;
    }
  }
  return json({ claimed: jobs?.length ?? 0, completed, retried });
});
