import { createHash, createCipheriv, randomBytes } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { createImportPlan, parseCsv } from "./license-import-core.mjs";

const EXPECTED_SUPABASE_URL = "https://ehuthmhjbeasojutvkef.supabase.co";
const sourcePath = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!sourcePath) {
  console.error("Usage: node scripts/import-legacy-licenses.mjs <CSV-or-folder> [--dry-run]");
  process.exit(1);
}

const sourceInfo = await stat(sourcePath);
const files = sourceInfo.isDirectory()
  ? (await readdir(sourcePath)).filter((name) => name.toLowerCase().endsWith(".csv")).map((name) => path.join(sourcePath, name))
  : [sourcePath];
const csvRows = [];
for (const file of files) csvRows.push(...parseCsv(await readFile(file, "utf8")));
const customerRows = csvRows.filter((row) => "email" in row && ("orders_count" in row || "subscriptions_count" in row));
const licenseRows = csvRows.filter((row) => "key" in row && ("activation_limit" in row || "instances_count" in row));
const plan = createImportPlan(customerRows, licenseRows);
if (!plan.licenses.length) throw new Error("No license records were found in the supplied CSV files");

if (dryRun) {
  console.log(`Preflight only: ${plan.customers.length} unique customers, ${plan.licenses.length} unique licenses, ${plan.purchases.length} distinct order references. No database writes were made.`);
  process.exit(0);
}

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const encryptionSecret = process.env.LICENSE_KEY_ENCRYPTION_KEY;
if (!supabaseUrl || !serviceRoleKey || !encryptionSecret) {
  console.error("Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and LICENSE_KEY_ENCRYPTION_KEY in the process environment.");
  process.exit(1);
}
if (supabaseUrl !== EXPECTED_SUPABASE_URL) throw new Error("SUPABASE_URL does not match the configured MySpaces project");
const encryptionKey = Buffer.from(encryptionSecret, "base64");
if (encryptionKey.length !== 32) throw new Error("LICENSE_KEY_ENCRYPTION_KEY must decode to 32 bytes");
const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

function encrypt(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64")}.${Buffer.concat([encrypted, cipher.getAuthTag()]).toString("base64")}`;
}

async function authUsersByEmail() {
  const users = new Map();
  for (let page = 1; page <= 100; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("Could not match legacy customers to MySpaces accounts");
    for (const user of data.users) if (user.email) users.set(user.email.trim().toLowerCase(), user.id);
    if (data.users.length < 1000) break;
  }
  return users;
}

const usersByEmail = await authUsersByEmail();
let customersInserted = 0;
let licensesInserted = 0;
let licensesExisting = 0;
let purchasesInserted = 0;

for (const customer of plan.customers) {
  const source = customer.sourceData;
  const record = {
    provider: "lemonsqueezy",
    user_id: usersByEmail.get(customer.email) ?? null,
    customer_email: customer.email,
    customer_name: source.name ?? source.user_name ?? null,
    status: source.status ?? "legacy_export",
    subscriptions_count: Number(source.subscriptions_count) || 0,
    orders_count: Number(source.orders_count) || 0,
    mrr: source.mrr || null,
    total_revenue_currency: source.total_revenue_currency || null,
    provider_created_at: source.created_at || null,
    source_data: source,
    updated_at: new Date().toISOString(),
  };
  const { error } = await admin.from("paid_customers").upsert(record, { onConflict: "provider,normalized_email" });
  if (error) throw new Error(`Could not import customer records (${error.code ?? "database error"})`);
  customersInserted += 1;
}

for (const license of plan.licenses) {
  const { data: existing, error: lookupError } = await admin.from("paid_license_keys")
    .select("id")
    .eq("key_sha256", license.keyHash)
    .maybeSingle();
  if (lookupError) throw new Error(`Could not check the existing license ledger (${lookupError.code ?? "database error"})`);
  if (existing) { licensesExisting += 1; continue; }

  const { error } = await admin.from("paid_license_keys").upsert({
    provider: "lemonsqueezy",
    provider_license_id: license.providerLicenseId,
    provider_order_id: license.providerOrderId,
    provider_order_item_id: license.providerOrderItemId,
    user_id: usersByEmail.get(license.email) ?? null,
    customer_email: license.email,
    product_name: license.productName ?? "MySpaces",
    plan_name: license.planName,
    variant_id: license.variantId,
    variant_name: license.variantName,
    key_sha256: license.keyHash,
    key_ciphertext: encrypt(license.key),
    status: license.status,
    verification_source: "legacy_export",
    activation_limit: license.activationLimit,
    instances_count: license.instancesCount,
    activation_count_baseline: license.instancesCount,
    disabled: license.disabled,
    expires_at: license.expiresAt,
    provider_created_at: license.providerCreatedAt,
    source_data: license.sourceData,
    last_verified_at: new Date().toISOString(),
  }, { onConflict: "key_sha256", ignoreDuplicates: true });
  if (error) throw new Error(`Could not import an encrypted license record (${error.code ?? "database error"})`);
  licensesInserted += 1;
}

for (const purchase of plan.purchases) {
  const { error } = await admin.from("paid_purchases").upsert({
    provider: "lemonsqueezy",
    provider_event_id: `legacy-license-order:${purchase.orderId}`,
    provider_order_id: purchase.orderId,
    customer_email: purchase.email,
    status: "legacy_license_export",
    occurred_at: null,
    details: {
      source: "license_export",
      license_ids: purchase.licenseIds,
      license_created_dates: purchase.licenseCreatedDates,
      purchase_dates: purchase.purchaseDates,
      source_order_details: purchase.orderDetails,
      purchase_date_available: purchase.purchaseDates.length > 0,
    },
  }, { onConflict: "provider_event_id" });
  if (error) throw new Error(`Could not import purchase references (${error.code ?? "database error"})`);
  purchasesInserted += 1;
}

console.log(`Import complete: ${customersInserted} customer snapshots, ${licensesInserted} new encrypted licenses, ${licensesExisting} licenses already present, ${purchasesInserted} order references. No keys or customer details were printed.`);
