import { createDecipheriv, createCipheriv, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";

const EXPECTED_SUPABASE_URL = "https://ehuthmhjbeasojutvkef.supabase.co";
const TABLES = [
  ["paid_customers", "id"],
  ["paid_purchases", "provider_event_id"],
  ["paid_subscriptions", "provider,provider_subscription_id"],
  ["paid_license_keys", "key_sha256"],
  ["paid_license_activations", "license_id,installation_id_sha256"],
  ["paid_license_validation_events", "id"],
  ["paid_license_sync_jobs", "license_id,provider,job_type"],
  ["paid_license_email_deliveries", "provider_grant_id"],
];

function getConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const backupKey = Buffer.from(process.env.LICENSE_REGISTRY_BACKUP_KEY ?? "", "base64");
  if (!url || !serviceKey || backupKey.length !== 32) {
    throw new Error("Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and a base64 32-byte LICENSE_REGISTRY_BACKUP_KEY in the process environment.");
  }
  if (url !== EXPECTED_SUPABASE_URL) throw new Error("SUPABASE_URL does not match the configured MySpaces project");
  return { url, serviceKey, backupKey };
}

function encrypt(payload, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `MSPL1.${iv.toString("base64")}.${ciphertext.toString("base64")}`;
}

function decrypt(envelope, key) {
  const [version, ivText, ciphertextText] = envelope.trim().split(".");
  if (version !== "MSPL1" || !ivText || !ciphertextText) throw new Error("Unsupported or malformed encrypted registry snapshot");
  const packed = Buffer.from(ciphertextText, "base64");
  if (packed.length < 17) throw new Error("Encrypted registry snapshot is truncated");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64"));
  decipher.setAuthTag(packed.subarray(packed.length - 16));
  return Buffer.concat([decipher.update(packed.subarray(0, -16)), decipher.final()]).toString("utf8");
}

async function readAll(admin, table) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from(table).select("*").range(offset, offset + 999);
    if (error) throw new Error(`Could not read ${table} (${error.code ?? "database error"})`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

const [mode, filePath, applyFlag] = process.argv.slice(2);
if (!(["backup", "restore"].includes(mode)) || !filePath) {
  console.error("Usage: node scripts/backup-paid-license-registry.mjs <backup|restore> <encrypted-file> [--apply]");
  process.exit(1);
}
const { url, serviceKey, backupKey } = getConfig();
const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

if (mode === "backup") {
  const tables = {};
  for (const [table] of TABLES) tables[table] = await readAll(admin, table);
  const payload = JSON.stringify({ format: "myspaces-paid-license-registry-v1", createdAt: new Date().toISOString(), tables });
  try {
    await writeFile(filePath, encrypt(payload, backupKey), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error("Backup destination already exists; choose a new filename");
    throw error;
  }
  const counts = TABLES.map(([table]) => `${table}=${tables[table].length}`).join(", ");
  console.log(`Encrypted registry backup created (${counts}). No key or customer details were printed.`);
} else {
  const envelope = await readFile(filePath, "utf8");
  const snapshot = JSON.parse(decrypt(envelope, backupKey));
  if (snapshot.format !== "myspaces-paid-license-registry-v1" || !snapshot.tables) throw new Error("Unrecognized registry backup format");
  for (const [table] of TABLES) {
    if (!Array.isArray(snapshot.tables[table])) throw new Error(`Backup is missing the ${table} table`);
  }
  if (applyFlag !== "--apply") {
    const counts = TABLES.map(([table]) => `${table}=${snapshot.tables[table].length}`).join(", ");
    console.log(`Restore preflight only (${counts}). No database writes were made. Pass --apply to restore.`);
    process.exit(0);
  }
  for (const [table, conflictKey] of TABLES) {
    const rows = snapshot.tables[table];
    for (let offset = 0; offset < rows.length; offset += 500) {
      const batch = rows.slice(offset, offset + 500).map((row) => {
        if (table !== "paid_customers") return row;
        const { normalized_email: _generatedEmail, ...insertable } = row;
        return insertable;
      });
      const { error } = await admin.from(table).upsert(batch, { onConflict: conflictKey, ignoreDuplicates: true });
      if (error) throw new Error(`Could not restore ${table} (${error.code ?? "database error"})`);
    }
  }
  console.log("Encrypted registry restore completed. No key or customer details were printed.");
}
