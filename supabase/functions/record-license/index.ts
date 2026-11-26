import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const POLAR_ORGANIZATION_ID = "6fe96b95-73e6-4233-918f-224f00406464";
const MYSPACES_LICENSE_BENEFIT_ID = "2addf068-928f-4c56-b7ed-83372e7df5a1";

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
  if (rawKey.length !== 32) throw new Error("LICENSE_KEY_ENCRYPTION_KEY must be base64 encoded 32-byte key material");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return `v1.${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(ciphertext)))}`;
}

async function verifyPolar(key: string) {
  const response = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ key, organization_id: POLAR_ORGANIZATION_ID, benefit_id: MYSPACES_LICENSE_BENEFIT_ID }),
  });
  if (!response.ok) return null;
  const license = await response.json();
  if (license.status !== "granted" || license.benefit_id !== MYSPACES_LICENSE_BENEFIT_ID) return null;
  return {
    provider: "polar",
    licenseId: license.id ?? null,
    customerId: license.customer_id ?? null,
    productId: license.product_id ?? null,
    productName: license.product?.name ?? "MySpaces Lifetime Pro",
    expiresAt: license.expires_at ?? null,
  };
}

async function verifyLemonSqueezy(key: string) {
  const response = await fetch("https://api.lemonsqueezy.com/v1/licenses/validate", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ license_key: key }),
  });
  const result = await response.json();
  if (!response.ok || result.license_key?.status !== "active") return null;
  return {
    provider: "lemonsqueezy",
    licenseId: result.license_key.id ?? null,
    customerId: result.meta?.customer_id ?? null,
    productId: result.meta?.product_id ?? null,
    productName: result.meta?.product_name ?? "MySpaces",
    expiresAt: result.license_key.expires_at ?? null,
  };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const authHeader = request.headers.get("Authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return json({ error: "Sign in before saving a license" }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authClient = createClient(url, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: { user }, error: authError } = await authClient.auth.getUser(token);
  if (authError || !user) return json({ error: "Invalid session" }, 401);

  let body: { licenseKey?: string };
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const licenseKey = body.licenseKey?.trim();
  if (!licenseKey || licenseKey.length > 512) return json({ error: "Invalid license key" }, 400);

  try {
    const verified = await verifyPolar(licenseKey) ?? await verifyLemonSqueezy(licenseKey);
    if (!verified) return json({ error: "License key could not be verified" }, 422);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const keyHash = await sha256Hex(licenseKey);
    const { data: existing } = await admin.from("paid_license_keys")
      .select("*")
      .eq("key_sha256", keyHash)
      .maybeSingle();
    if (existing?.user_id && existing.user_id !== user.id) {
      return json({ error: "This license is already attached to another account" }, 409);
    }
    const { error } = await admin.from("paid_license_keys").upsert({
      ...(existing ?? {}),
      provider: verified.provider,
      provider_license_id: verified.licenseId,
      provider_customer_id: verified.customerId,
      user_id: user.id,
      customer_email: user.email ?? null,
      product_id: verified.productId,
      product_name: verified.productName,
      key_sha256: keyHash,
      key_ciphertext: await encryptLicenseKey(licenseKey),
      status: "active",
      verification_source: "provider",
      expires_at: verified.expiresAt,
      last_verified_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "key_sha256" });
    if (error) throw error;
    return json({ recorded: true });
  } catch (error) {
    console.error("Failed to record verified license", error);
    return json({ error: "License verified but could not be saved to account records" }, 503);
  }
});
