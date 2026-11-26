import { Webhook } from "npm:standardwebhooks@1.0.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

const MYSPACES_ORGANIZATION_ID = Deno.env.get("POLAR_ORGANIZATION_ID") ?? "6fe96b95-73e6-4233-918f-224f00406464";
const MYSPACES_LICENSE_BENEFIT_ID = Deno.env.get("POLAR_LICENSE_BENEFIT_ID") ?? "2addf068-928f-4c56-b7ed-83372e7df5a1";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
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

async function findLicenseKey(customerId: string, grantTime: number, accessToken: string, apiBase: string) {
  const candidates: Array<{ key: string; id: string; created_at: string; customer_id: string }> = [];
  for (let page = 1; page <= 10; page += 1) {
    const query = new URLSearchParams({
      organization_id: MYSPACES_ORGANIZATION_ID,
      benefit_id: MYSPACES_LICENSE_BENEFIT_ID,
      status: "granted",
      page: String(page),
      limit: "100",
    });
    const response = await fetch(`${apiBase}/v1/license-keys/?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Polar license lookup failed (${response.status})`);
    const result = await response.json();
    const items = Array.isArray(result.items) ? result.items : [];
    for (const item of items) {
      // `status=granted` is enforced by the API filter; current API list
      // responses do not always include a status property on each item.
      if (item.customer_id !== customerId || !item.key || !item.created_at) continue;
      const age = Math.abs(Date.parse(item.created_at) - grantTime);
      if (Number.isFinite(age) && age <= 10 * 60 * 1000) {
        candidates.push({ key: item.key, id: item.id, created_at: item.created_at, customer_id: item.customer_id });
      }
    }
    if (items.length < 100 || candidates.length) break;
  }

  candidates.sort((left, right) => Math.abs(Date.parse(left.created_at) - grantTime) - Math.abs(Date.parse(right.created_at) - grantTime));
  if (!candidates.length) return null;
  if (candidates.length > 1 &&
      Math.abs(Date.parse(candidates[0].created_at) - grantTime) === Math.abs(Date.parse(candidates[1].created_at) - grantTime)) {
    throw new Error("More than one license key matches this benefit grant");
  }
  return candidates[0];
}

async function deliverLicenseEmail(data: Record<string, any>) {
  if (data.benefit_id !== MYSPACES_LICENSE_BENEFIT_ID) return json({ received: true, ignored: true });
  if (!data.is_granted || data.is_revoked) return json({ received: true, ignored: true });

  const email = data.customer?.email;
  const customerId = data.customer_id ?? data.customer?.id;
  if (!email || !customerId) return json({ error: "License grant is missing customer details" }, 422);

  const accessToken = Deno.env.get("POLAR_ACCESS_TOKEN");
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("LICENSE_EMAIL_FROM");
  if (!accessToken || !resendKey || !from) return json({ error: "License email delivery is not configured" }, 503);

  const apiBase = (Deno.env.get("POLAR_API_BASE_URL") ?? "https://api.polar.sh").replace(/\/+$/, "");
  const grantTime = Date.parse(data.granted_at ?? data.created_at ?? new Date().toISOString());
  let license: Awaited<ReturnType<typeof findLicenseKey>> = null;
  for (let attempt = 0; attempt < 6 && !license; attempt += 1) {
    license = await findLicenseKey(customerId, grantTime, accessToken, apiBase);
    if (!license && attempt < 5) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (!license) return json({ error: "The granted license key is not available yet" }, 503);

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const licenseHash = await sha256Hex(license.key);
  const { data: priorLicense, error: priorLicenseError } = await admin.from("paid_license_keys")
    .select("*").eq("key_sha256", licenseHash).maybeSingle();
  if (priorLicenseError) throw new Error("Could not check the existing license ledger");
  const { error: keyRecordError } = await admin.from("paid_license_keys").upsert({
    ...(priorLicense ?? {}),
    provider: "polar",
    provider_license_id: license.id,
    provider_customer_id: customerId,
    provider_order_id: data.order_id == null ? null : String(data.order_id),
    provider_benefit_grant_id: data.id,
    customer_email: email,
    product_name: "MySpaces Lifetime Pro",
    key_sha256: licenseHash,
    key_ciphertext: await encryptLicenseKey(license.key),
    status: "active",
    verification_source: "provider",
    expires_at: license.expires_at ?? null,
    last_verified_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: "key_sha256" });
  if (keyRecordError) {
    console.error("Could not save the issued Polar license", keyRecordError);
    return json({ error: "Could not save the issued license" }, 503);
  }

  const { data: priorCustomer, error: priorCustomerError } = await admin.from("paid_customers")
    .select("user_id,customer_name").eq("provider", "polar").eq("normalized_email", email.trim().toLowerCase()).maybeSingle();
  if (priorCustomerError) throw new Error("Could not check the existing customer record");
  const { error: customerRecordError } = await admin.from("paid_customers").upsert({
    provider: "polar",
    provider_customer_id: customerId,
    user_id: priorCustomer?.user_id ?? null,
    customer_email: email,
    customer_name: priorCustomer?.customer_name ?? data.customer?.name ?? null,
    status: "customer",
    updated_at: new Date().toISOString(),
  }, { onConflict: "provider,normalized_email" });
  if (customerRecordError) {
    console.error("Could not save the Polar customer record", customerRecordError.code ?? "database error");
    return json({ error: "Could not save the customer record" }, 503);
  }

  const safeKey = escapeHtml(license.key);
  const text = [
    "Thanks for purchasing MySpaces Lifetime.",
    "",
    `Your license key: ${license.key}`,
    "",
    "To activate it, open MySpaces → Settings → License, paste the key, and choose Activate.",
    "Your license unlocks unlimited spaces and sync.",
    "",
    "If you need help, reply to this email or contact dev.oilor@gmail.com.",
  ].join("\n");
  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `polar-license-${data.id}`,
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Your MySpaces Lifetime license",
      text,
      html: `<p>Thanks for purchasing MySpaces Lifetime.</p><p><strong>Your license key:</strong></p><p><code>${safeKey}</code></p><p>To activate it, open MySpaces → Settings → License, paste the key, and choose Activate.</p><p>Your license unlocks unlimited spaces and sync.</p><p>If you need help, contact <a href="mailto:dev.oilor@gmail.com">dev.oilor@gmail.com</a>.</p>`,
    }),
  });
  if (!emailResponse.ok) {
    console.error("MySpaces license email provider returned an error", emailResponse.status);
    return json({ error: "Could not send the license email" }, 502);
  }

  const emailResult = await emailResponse.json();
  const { error } = await admin.from("paid_license_email_deliveries").upsert({
    provider_grant_id: data.id,
    provider_customer_id: customerId,
    provider_license_id: license.id,
    customer_email: email,
    provider_email_id: emailResult.id ?? null,
    status: "sent",
    sent_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: "provider_grant_id" });
  if (error) {
    console.error("Could not record license email delivery", error);
    return json({ error: "Email sent but delivery record could not be saved" }, 500);
  }
  return json({ received: true, emailSent: true });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = Deno.env.get("POLAR_WEBHOOK_SECRET");
  if (!secret) return json({ error: "Webhook secret is not configured" }, 503);

  const rawBody = await request.text();
  try {
    new Webhook(secret).verify(rawBody, {
      "webhook-id": request.headers.get("webhook-id") ?? "",
      "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
      "webhook-signature": request.headers.get("webhook-signature") ?? "",
    });
  } catch {
    return json({ error: "Invalid webhook signature" }, 401);
  }

  let event: Record<string, any>;
  try { event = JSON.parse(rawBody); } catch { return json({ error: "Invalid JSON" }, 400); }
  const data = event.data ?? {};
  const eventId = request.headers.get("webhook-id");
  if (!eventId || !event.type) return json({ error: "Missing event metadata" }, 400);

  if (event.type === "benefit_grant.created") {
    try {
      return await deliverLicenseEmail(data);
    } catch (error) {
      console.error("Could not deliver MySpaces license email", error);
      return json({ error: "Could not deliver MySpaces license email" }, 503);
    }
  }

  if (["benefit_grant.updated", "benefit_grant.revoked"].includes(event.type) && data.benefit_id === MYSPACES_LICENSE_BENEFIT_ID) {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return json({ error: "License registry is not configured" }, 503);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const revoked = event.type === "benefit_grant.revoked" || data.is_revoked === true || data.is_granted === false;
    if (revoked) {
      const { error } = await admin.from("paid_license_keys").update({
        status: event.type === "benefit_grant.revoked" || data.is_revoked === true ? "revoked" : "disabled",
        disabled: true,
        last_provider_sync_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("provider", "polar").eq("provider_benefit_grant_id", String(data.id));
      if (error) {
        console.error("Could not sync revoked Polar benefit grant", error.code ?? "database error");
        return json({ error: "Could not update revoked license" }, 503);
      }
    }
    return json({ received: true });
  }

  const relevant = new Set([
    "order.paid", "order.refunded", "order.updated",
    "subscription.created", "subscription.active", "subscription.updated",
    "subscription.canceled", "subscription.revoked", "subscription.past_due",
    "subscription.resumed", "subscription.paused",
  ]);
  if (!relevant.has(event.type)) return json({ received: true, ignored: true });

  const customer = data.customer ?? {};
  const product = data.product ?? data.products?.[0] ?? {};
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const details: Record<string, unknown> = {};
  for (const field of ["billing_reason", "paid", "refunded", "recurring_interval", "license_key_id"]) {
    if (data[field] !== undefined) details[field] = data[field];
  }
  const { error } = await admin.from("paid_purchases").upsert({
    provider: "polar",
    provider_event_id: eventId,
    provider_customer_id: data.customer_id ?? customer.id ?? null,
    provider_order_id: data.order_id ?? data.id ?? null,
    provider_subscription_id: data.subscription_id ?? null,
    customer_email: data.customer_email ?? customer.email ?? null,
    product_id: data.product_id ?? product.id ?? null,
    product_name: data.product_name ?? product.name ?? null,
    status: event.type,
    amount: data.total_amount ?? data.amount ?? null,
    currency: data.currency ?? null,
    occurred_at: event.timestamp ?? new Date().toISOString(),
    details,
    updated_at: new Date().toISOString(),
  }, { onConflict: "provider_event_id" });
  if (error) {
    console.error("Could not record Polar billing event", error);
    return json({ error: "Could not save billing event" }, 500);
  }

  const customerEmail = data.customer_email ?? customer.email ?? null;
  if (customerEmail) {
    const { error: customerError } = await admin.from("paid_customers").upsert({
      provider: "polar",
      provider_customer_id: data.customer_id ?? customer.id ?? null,
      customer_email: customerEmail,
      customer_name: customer.name ?? null,
      status: "customer",
      updated_at: new Date().toISOString(),
    }, { onConflict: "provider,normalized_email" });
    if (customerError) {
      console.error("Could not sync Polar customer", customerError.code ?? "database error");
      return json({ error: "Could not save customer record" }, 503);
    }
  }

  if (event.type.startsWith("subscription.") && data.id) {
    const { error: subscriptionError } = await admin.from("paid_subscriptions").upsert({
      provider: "polar",
      provider_subscription_id: String(data.id),
      provider_customer_id: data.customer_id ?? customer.id ?? null,
      customer_email: customerEmail,
      product_id: data.product_id ?? product.id ?? null,
      product_name: data.product_name ?? product.name ?? null,
      status: event.type.replace("subscription.", ""),
      current_period_start: data.current_period_start ?? null,
      current_period_end: data.current_period_end ?? null,
      cancel_at_period_end: data.cancel_at_period_end ?? null,
      source_data: data,
      last_synced_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "provider,provider_subscription_id" });
    if (subscriptionError) {
      console.error("Could not sync Polar subscription", subscriptionError.code ?? "database error");
      return json({ error: "Could not save subscription record" }, 503);
    }
  }

  if (event.type === "order.refunded" || data.refunded === true) {
    const orderId = data.order_id ?? data.id;
    if (orderId) {
      const { error: revokeError } = await admin.from("paid_license_keys")
        .update({ status: "refunded", disabled: true, updated_at: new Date().toISOString() })
        .eq("provider", "polar").eq("provider_order_id", String(orderId));
      if (revokeError) {
        console.error("Could not revoke refunded Polar licenses", revokeError.code ?? "database error");
        return json({ error: "Could not update refunded license" }, 503);
      }
    }
  }
  return json({ received: true });
});
