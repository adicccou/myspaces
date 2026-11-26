import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isProviderAvailabilityFailure, ledgerDecision, providerDecision } from "../_shared/license-policy.mjs";

const POLAR_ORGANIZATION_ID = "6fe96b95-73e6-4233-918f-224f00406464";
const POLAR_BENEFIT_ID = "2addf068-928f-4c56-b7ed-83372e7df5a1";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function encryptLicenseKey(value: string): Promise<string> {
  const secret = Deno.env.get("LICENSE_KEY_ENCRYPTION_KEY");
  if (!secret) throw new Error("LICENSE_KEY_ENCRYPTION_KEY is not configured");
  const rawKey = Uint8Array.from(atob(secret), (char) => char.charCodeAt(0));
  if (rawKey.length !== 32) throw new Error("LICENSE_KEY_ENCRYPTION_KEY must be base64-encoded 32-byte key material");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return `v1.${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(ciphertext)))}`;
}

type ProviderResult = {
  kind: "valid" | "invalid" | "unavailable";
  provider: "polar" | "lemonsqueezy";
  statusCode?: number;
  reason?: string;
  license?: Record<string, unknown>;
};

function unavailable(provider: ProviderResult["provider"], statusCode?: number): ProviderResult {
  return { kind: "unavailable", provider, statusCode, reason: "provider_unavailable" };
}

function invalid(provider: ProviderResult["provider"], statusCode?: number, reason = "provider_invalid"): ProviderResult {
  return { kind: "invalid", provider, statusCode, reason };
}

async function checkPolar(licenseKey: string): Promise<ProviderResult> {
  try {
    const response = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ key: licenseKey, organization_id: POLAR_ORGANIZATION_ID, benefit_id: POLAR_BENEFIT_ID }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (isProviderAvailabilityFailure(response.status)) return unavailable("polar", response.status);
    if (!response.ok) return invalid("polar", response.status);
    const data = await response.json();
    const decision = providerDecision({
      kind: "response",
      status: data.status,
      expiresAt: data.expires_at,
      disabled: data.benefit_id !== POLAR_BENEFIT_ID,
    });
    if (!decision.valid) return invalid("polar", response.status, decision.reason);
    return {
      kind: "valid",
      provider: "polar",
      statusCode: response.status,
      license: {
        provider_license_id: data.id ?? null,
        provider_customer_id: data.customer_id ?? null,
        product_id: data.product_id ?? data.product?.id ?? null,
        product_name: data.product?.name ?? "MySpaces Lifetime Pro",
        status: "active",
        disabled: false,
        expires_at: data.expires_at ?? null,
        activation_limit: data.limit_activations ?? null,
        instances_count: Number(data.usage ?? 0),
        activation_count_baseline: Number(data.usage ?? 0),
        source_data: {
          benefit_id: data.benefit_id ?? null,
          status: data.status ?? null,
          usage: data.usage ?? null,
          limit_activations: data.limit_activations ?? null,
        },
      },
    };
  } catch {
    return unavailable("polar");
  }
}

async function checkLemonSqueezy(licenseKey: string): Promise<ProviderResult> {
  try {
    const response = await fetch("https://api.lemonsqueezy.com/v1/licenses/validate", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ license_key: licenseKey }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (isProviderAvailabilityFailure(response.status)) return unavailable("lemonsqueezy", response.status);
    if (!response.ok) return invalid("lemonsqueezy", response.status);
    const data = await response.json();
    const licenseKeyData = data.license_key ?? {};
    const decision = providerDecision({
      kind: "response",
      status: licenseKeyData.status,
      expiresAt: licenseKeyData.expires_at,
      disabled: Boolean(licenseKeyData.disabled),
    });
    if (!data.valid || !decision.valid) return invalid("lemonsqueezy", response.status, decision.reason);
    const meta = data.meta ?? {};
    return {
      kind: "valid",
      provider: "lemonsqueezy",
      statusCode: response.status,
      license: {
        provider_license_id: licenseKeyData.id == null ? null : String(licenseKeyData.id),
        provider_customer_id: meta.customer_id == null ? null : String(meta.customer_id),
        provider_order_id: meta.order_id == null ? null : String(meta.order_id),
        provider_order_item_id: meta.order_item_id == null ? null : String(meta.order_item_id),
        customer_email: meta.customer_email ?? null,
        product_id: meta.product_id == null ? null : String(meta.product_id),
        product_name: meta.product_name ?? null,
        variant_id: meta.variant_id == null ? null : String(meta.variant_id),
        variant_name: meta.variant_name ?? null,
        status: licenseKeyData.status,
        disabled: Boolean(licenseKeyData.disabled),
        expires_at: licenseKeyData.expires_at ?? null,
        activation_limit: licenseKeyData.activation_limit ?? null,
        instances_count: Number(licenseKeyData.activation_usage ?? licenseKeyData.instances_count ?? 0),
        activation_count_baseline: Number(licenseKeyData.activation_usage ?? licenseKeyData.instances_count ?? 0),
        provider_created_at: licenseKeyData.created_at ?? null,
        plan_name: meta.variant_name ?? meta.product_name ?? null,
        source_data: {
          provider_status: licenseKeyData.status ?? null,
          activation_usage: licenseKeyData.activation_usage ?? null,
          activation_limit: licenseKeyData.activation_limit ?? null,
        },
      },
    };
  } catch {
    return unavailable("lemonsqueezy");
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { licenseKey?: unknown; installationId?: unknown };
  try { body = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (typeof body.licenseKey !== "string" || !body.licenseKey.trim() || body.licenseKey.length > 512 ||
    typeof body.installationId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.installationId)) {
    return json({ error: "Invalid license activation request" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json({ error: "License registry is unavailable" }, 503);

  const licenseKey = body.licenseKey.trim();
  const keyHash = await sha256Hex(licenseKey);
  const installationHash = await sha256Hex(body.installationId);
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const requestId = crypto.randomUUID();
  let userId: string | null = null;
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (token) {
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (anonKey) {
      const authClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data } = await authClient.auth.getUser(token);
      userId = data.user?.id ?? null;
    }
  }

  const { data: existing, error: lookupError } = await admin.from("paid_license_keys")
    .select("*")
    .eq("key_sha256", keyHash)
    .maybeSingle();
  if (lookupError) return json({ error: "License registry could not be checked" }, 503);

  const providerResults: ProviderResult[] = existing?.provider === "polar"
    ? [await checkPolar(licenseKey)]
    : existing?.provider === "lemonsqueezy"
      ? [await checkLemonSqueezy(licenseKey)]
      : [await checkPolar(licenseKey), await checkLemonSqueezy(licenseKey)];
  const providerValid = providerResults.find((result) => result.kind === "valid");
  const providerExplicitInvalid = existing
    ? providerResults.find((result) => result.kind === "invalid")
    : undefined;
  const providerUnavailable = providerResults.some((result) => result.kind === "unavailable");

  async function logResult(result: string, provider: string | null, reason: string, statusCode?: number) {
    const { error } = await admin.from("paid_license_validation_events").insert({
      license_id: existing?.id ?? null,
      provider,
      result,
      reason,
      provider_status_code: statusCode ?? null,
      installation_id_sha256: installationHash,
      request_id: requestId,
    });
    if (error) console.error("Could not record a license validation event", error.code ?? "database error");
  }

  let selectedProvider: ProviderResult | undefined;
  if (providerValid) {
    selectedProvider = providerValid;
  } else if (providerExplicitInvalid) {
    const terminalStatus = providerExplicitInvalid.reason === "expired" ? "expired"
      : ["disabled", "revoked", "refunded"].includes(providerExplicitInvalid.reason ?? "") ? providerExplicitInvalid.reason
      : "invalid";
    const { error } = await admin.from("paid_license_keys").update({
      status: terminalStatus,
      disabled: ["disabled", "revoked", "refunded"].includes(terminalStatus),
      last_provider_sync_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", existing.id);
    if (error) return json({ error: "Provider rejection could not be synchronized" }, 503);
    await logResult("provider_invalid", existing.provider, terminalStatus, providerExplicitInvalid.statusCode);
    return json({ valid: false, source: "provider", reason: terminalStatus });
  }

  if (selectedProvider) {
    const providerLicense = selectedProvider.license!;
    if (existing?.user_id && userId && existing.user_id !== userId) {
      await logResult("activation_denied", selectedProvider.provider, "license_attached_to_other_account", selectedProvider.statusCode);
      return json({ valid: false, reason: "This license is attached to another account." }, 409);
    }
    const record = {
      ...(existing ?? {}),
      ...providerLicense,
      provider: selectedProvider.provider,
      user_id: existing?.user_id ?? userId,
      customer_email: providerLicense.customer_email ?? existing?.customer_email ?? null,
      key_sha256: keyHash,
      key_ciphertext: existing?.key_ciphertext ?? await encryptLicenseKey(licenseKey),
      verification_source: "provider",
      last_verified_at: new Date().toISOString(),
      last_provider_sync_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { error } = await admin.from("paid_license_keys").upsert(record, { onConflict: "key_sha256" });
    if (error) return json({ error: "Verified license could not be saved to the registry" }, 503);

    if (record.customer_email) {
      const { error: customerError } = await admin.from("paid_customers").upsert({
        provider: selectedProvider.provider,
        provider_customer_id: record.provider_customer_id ?? null,
        user_id: record.user_id,
        customer_email: record.customer_email,
        customer_name: providerLicense.customer_name ?? null,
        status: "customer",
        updated_at: new Date().toISOString(),
      }, { onConflict: "provider,normalized_email" });
      if (customerError) console.error("Could not sync the license customer record", customerError.code ?? "database error");
    }

    const { data: activation, error: activationError } = await admin.rpc("activate_paid_license", {
      p_key_sha256: keyHash,
      p_installation_id_sha256: installationHash,
      p_user_id: record.user_id,
      p_activation_source: "provider",
    });
    if (activationError) return json({ error: "License activation could not be recorded" }, 503);
    if (!activation?.valid) {
      await logResult("activation_denied", selectedProvider.provider, activation?.reason ?? "activation_denied", selectedProvider.statusCode);
      return json({ valid: false, source: "provider", reason: activation?.reason ?? "activation_denied" });
    }
    await logResult("provider_valid", selectedProvider.provider, "provider_valid", selectedProvider.statusCode);
    return json({ valid: true, source: "provider" });
  }

  if (existing && providerUnavailable) {
    if (existing.user_id && userId && existing.user_id !== userId) {
      await logResult("activation_denied", existing.provider, "license_attached_to_other_account");
      return json({ valid: false, reason: "This license is attached to another account." }, 409);
    }
    const { error: queueError } = await admin.from("paid_license_sync_jobs").upsert({
      license_id: existing.id,
      provider: existing.provider,
      job_type: "refresh_provider_state",
      status: "pending",
      next_attempt_at: new Date().toISOString(),
      last_error: "Provider was unavailable during activation validation",
      updated_at: new Date().toISOString(),
    }, { onConflict: "license_id,provider,job_type" });
    if (queueError) console.error("Could not queue provider license reconciliation", queueError.code ?? "database error");

    const providerResult = providerResults.find((result) => result.kind === "unavailable");
    await logResult("provider_unavailable", existing.provider, "provider_unavailable", providerResult?.statusCode);
    const decision = ledgerDecision(existing);
    if (!decision.valid) {
      await logResult("activation_denied", existing.provider, decision.reason, providerResult?.statusCode);
      return json({ valid: false, source: "database", reason: decision.reason });
    }
    if (!existing.user_id && userId) {
      const { error: linkError } = await admin.from("paid_license_keys").update({ user_id: userId, updated_at: new Date().toISOString() }).eq("id", existing.id);
      if (linkError) return json({ error: "License account link could not be saved" }, 503);
    }
    const { data: activation, error: activationError } = await admin.rpc("activate_paid_license", {
      p_key_sha256: keyHash,
      p_installation_id_sha256: installationHash,
      p_user_id: existing.user_id ?? userId,
      p_activation_source: "database",
    });
    if (activationError) return json({ error: "Database fallback activation could not be recorded" }, 503);
    if (!activation?.valid) {
      await logResult("activation_denied", existing.provider, activation?.reason ?? "activation_denied", providerResult?.statusCode);
      return json({ valid: false, source: "database", reason: activation?.reason ?? "activation_denied" });
    }
    await logResult("database_fallback", existing.provider, "provider_unavailable", providerResult?.statusCode);
    return json({ valid: true, source: "database" });
  }

  await logResult("provider_invalid", providerResults.at(-1)?.provider ?? null, "not_verified", providerResults.at(-1)?.statusCode);
  return json({ valid: false, reason: "License key could not be verified." }, 422);
});
