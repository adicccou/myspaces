import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ORGANIZATIONS = {
  production: {
    id: "6fe96b95-73e6-4233-918f-224f00406464",
    benefitId: "2addf068-928f-4c56-b7ed-83372e7df5a1",
    baseUrl: "https://api.polar.sh",
    tokenName: "POLAR_ACCESS_TOKEN",
  },
  sandbox: {
    id: "9d018324-0c79-4975-9b1b-2e4a77b76939",
    benefitId: "11c90b66-cfed-46f2-9067-9fbff020cf55",
    baseUrl: "https://sandbox-api.polar.sh",
    tokenName: "POLAR_SANDBOX_ACCESS_TOKEN",
  },
} as const;

const allowedOrigins = new Set([
  "https://myspaces.app",
  "https://www.myspaces.app",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function response(body: unknown, status: number, origin: string | null) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "content-type, apikey, authorization, x-client-info");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function encryptLicenseKey(value: string): Promise<string> {
  const secret = Deno.env.get("LICENSE_KEY_ENCRYPTION_KEY");
  if (!secret) throw new Error("LICENSE_KEY_ENCRYPTION_KEY is not configured");
  const rawKey = Uint8Array.from(atob(secret), (character) => character.charCodeAt(0));
  if (rawKey.length !== 32) throw new Error("LICENSE_KEY_ENCRYPTION_KEY must contain 32 bytes");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return `v1.${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(ciphertext)))}`;
}

async function findCustomerLicense(customerId: string, organizationId: string, benefitId: string, token: string, apiBase: string) {
  for (let page = 1; page <= 20; page += 1) {
    const query = new URLSearchParams({
      organization_id: organizationId,
      benefit_id: benefitId,
      status: "granted",
      page: String(page),
      limit: "100",
    });
    const result = await fetch(`${apiBase}/v1/license-keys/?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (!result.ok) throw new Error(`Polar license lookup failed (${result.status})`);
    const body = await result.json();
    const items = Array.isArray(body.items) ? body.items : [];
    // The `status=granted` filter is enforced by Polar. Its list response
    // does not consistently include a status field on each license record.
    const matches = items.filter((item: Record<string, unknown>) =>
      item.customer_id === customerId && item.benefit_id === benefitId && typeof item.key === "string"
    );
    if (matches.length) return matches.map((item: Record<string, unknown>) => ({ id: item.id, key: item.key }));
    if (items.length < 100) break;
  }
  return [];
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") return response({}, 200, origin);
  if (request.method !== "POST") return response({ error: "Method not allowed" }, 405, origin);
  if (origin && !allowedOrigins.has(origin)) return response({ error: "Origin not allowed" }, 403, origin);

  let body: { checkoutId?: unknown; environment?: unknown };
  try { body = await request.json(); } catch { return response({ error: "Invalid request" }, 400, origin); }
  if (!isUuid(body.checkoutId)) return response({ error: "Invalid checkout receipt" }, 400, origin);

  const environment = body.environment === "sandbox" ? "sandbox" : "production";
  const polar = ORGANIZATIONS[environment];
  const token = Deno.env.get(polar.tokenName);
  if (!token) return response({ error: "Purchase delivery is not configured" }, 503, origin);

  try {
    const checkoutResponse = await fetch(`${polar.baseUrl}/v1/checkouts/${body.checkoutId}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (checkoutResponse.status === 404) return response({ error: "Purchase receipt not found" }, 404, origin);
    if (!checkoutResponse.ok) throw new Error(`Polar checkout lookup failed (${checkoutResponse.status})`);
    const checkout = await checkoutResponse.json();
    const products = [checkout.product, ...(Array.isArray(checkout.products) ? checkout.products : [])].filter(Boolean);
    const includesLifetimeBenefit = products.some((product: Record<string, unknown>) =>
      Array.isArray(product.benefits) && product.benefits.some((benefit: Record<string, unknown>) => benefit.id === polar.benefitId)
    );
    if (checkout.organization_id !== polar.id || checkout.status !== "succeeded" || !isUuid(checkout.customer_id) || !includesLifetimeBenefit) {
      return response({ error: "No completed MySpaces Lifetime purchase was found for this receipt" }, 404, origin);
    }

    const licenseKeys = await findCustomerLicense(checkout.customer_id, polar.id, polar.benefitId, token, polar.baseUrl);
    if (!licenseKeys.length) return response({ status: "pending" }, 202, origin);

    // Save the purchase through the same service-only ledger used by webhooks.
    // Webhooks remain the primary durable path; this covers a buyer returning
    // before the asynchronous grant webhook finishes.
    if (environment === "production") {
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!supabaseUrl || !serviceKey || !Deno.env.get("LICENSE_KEY_ENCRYPTION_KEY")) {
        return response({ error: "The paid-license registry is not configured" }, 503, origin);
      }
      try {
        const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
        const customerEmail = checkout.customer_email ?? checkout.customer?.email ?? null;
        const { error: purchaseError } = await admin.from("paid_purchases").upsert({
          provider: "polar",
          provider_event_id: `checkout:${checkout.id}`,
          provider_customer_id: checkout.customer_id,
          provider_order_id: checkout.order_id ?? null,
          customer_email: customerEmail,
          product_id: checkout.product_id ?? null,
          product_name: "MySpaces Lifetime Pro",
          status: "checkout.succeeded",
          amount: checkout.total_amount ?? null,
          currency: checkout.currency ?? null,
          occurred_at: checkout.modified_at ?? checkout.created_at ?? new Date().toISOString(),
          details: { source: "purchase-return" },
          updated_at: new Date().toISOString(),
        }, { onConflict: "provider_event_id" });
        if (purchaseError) throw new Error("purchase_audit_write_failed");

        if (customerEmail) {
          const { data: priorCustomer, error: customerLookupError } = await admin.from("paid_customers")
            .select("user_id,customer_name")
            .eq("provider", "polar").eq("normalized_email", customerEmail.trim().toLowerCase()).maybeSingle();
          if (customerLookupError) throw new Error("customer_lookup_failed");
          const { error: customerError } = await admin.from("paid_customers").upsert({
            provider: "polar",
            provider_customer_id: checkout.customer_id,
            user_id: priorCustomer?.user_id ?? null,
            customer_email: customerEmail,
            customer_name: checkout.customer?.name ?? priorCustomer?.customer_name ?? null,
            status: "customer",
            updated_at: new Date().toISOString(),
          }, { onConflict: "provider,normalized_email" });
          if (customerError) throw new Error("customer_record_write_failed");
        }

        for (const license of licenseKeys) {
          const key = String(license.key);
          const keyHash = await sha256Hex(key);
          const { data: priorLicense, error: licenseLookupError } = await admin.from("paid_license_keys")
            .select("*").eq("key_sha256", keyHash).maybeSingle();
          if (licenseLookupError) throw new Error("license_lookup_failed");
          const { error: licenseError } = await admin.from("paid_license_keys").upsert({
            ...(priorLicense ?? {}),
            provider: "polar",
            provider_license_id: license.id,
            provider_customer_id: checkout.customer_id,
            provider_order_id: checkout.order_id ?? priorLicense?.provider_order_id ?? null,
            customer_email: customerEmail ?? priorLicense?.customer_email ?? null,
            product_id: checkout.product_id ?? null,
            product_name: "MySpaces Lifetime Pro",
            key_sha256: keyHash,
            key_ciphertext: priorLicense?.key_ciphertext ?? await encryptLicenseKey(key),
            status: "active",
            disabled: false,
            verification_source: "provider",
            last_verified_at: new Date().toISOString(),
            last_provider_sync_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }, { onConflict: "key_sha256" });
          if (licenseError) throw new Error("license_record_write_failed");
        }
      } catch (error) {
        console.error("Could not persist purchase-return license records", error instanceof Error ? error.message : "database error");
        return response({ error: "Could not securely save your purchase yet. Please retry this page shortly." }, 503, origin);
      }
    }

    return response({ licenseKeys }, 200, origin);
  } catch (error) {
    console.error("Could not retrieve MySpaces purchase license", error);
    return response({ error: "Could not retrieve your license right now" }, 503, origin);
  }
});
