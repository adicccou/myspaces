import { Webhook } from "npm:standardwebhooks@1.0.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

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
  return json({ received: true });
});
