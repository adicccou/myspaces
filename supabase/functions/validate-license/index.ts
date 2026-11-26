const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: { installationId?: unknown };
  try { body = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (typeof body.installationId !== "string") {
    return json({ valid: false, upgradeRequired: true, error: "Update MySpaces to activate licenses through the provider-independent activation service." }, 410);
  }
  return json({ valid: false, upgradeRequired: true, error: "Use the activate-license endpoint." }, 410);
});
