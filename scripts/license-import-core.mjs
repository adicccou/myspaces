import { createHash } from "node:crypto";

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [rawHeaders, ...values] = rows;
  if (!rawHeaders) return [];
  const headers = rawHeaders.map((header) => header.replace(/^\uFEFF/, "").trim());
  return values.map((valuesRow) => Object.fromEntries(headers.map((header, index) => [header, valuesRow[index] ?? ""])));
}

export function normalizedEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  return email || null;
}

export function isTrue(value) {
  return ["true", "1", "yes"].includes(String(value ?? "").trim().toLowerCase());
}

export function licenseStatus(row) {
  if (isTrue(row.disabled)) return "disabled";
  const status = String(row.status ?? "inactive").trim().toLowerCase();
  return status || "inactive";
}

function restrictiveStatusRank(status) {
  if (["revoked", "disabled", "refunded", "expired", "invalid"].includes(status)) return 3;
  if (status === "inactive") return 0;
  if (["active", "granted"].includes(status)) return 1;
  return 2;
}

export function createImportPlan(customerRows, licenseRows) {
  const customers = new Map();
  for (const row of customerRows) {
    const email = normalizedEmail(row.email ?? row.user_email);
    if (!email) continue;
    const current = customers.get(email);
    if (!current) customers.set(email, { email, sourceData: { ...row } });
    else current.sourceData = { ...current.sourceData, ...row };
  }

  const licenses = new Map();
  for (const row of licenseRows) {
    const key = String(row.key ?? "").trim();
    if (!key) continue;
    const keyHash = createHash("sha256").update(key).digest("hex");
    const status = licenseStatus(row);
    const rawLimit = String(row.activation_limit ?? "").trim();
    const activationLimit = rawLimit === "" ? null : Number(rawLimit);
    if (activationLimit !== null && (!Number.isInteger(activationLimit) || activationLimit < 0)) {
      throw new Error("License CSV contains an invalid activation limit");
    }
    const prior = licenses.get(keyHash);
    if (prior && restrictiveStatusRank(prior.status) >= restrictiveStatusRank(status)) continue;
    const sourceData = { ...row };
    delete sourceData.key;
    licenses.set(keyHash, {
      key,
      keyHash,
      status,
      email: normalizedEmail(row.user_email),
      providerLicenseId: row.id || null,
      providerOrderId: row.order_id || null,
      providerOrderItemId: row.order_item_id || null,
      productName: row.product_name || null,
      planName: row.plan_name || row.variant_name || row.plan || null,
      variantId: row.variant_id || null,
      variantName: row.variant_name || null,
      activationLimit,
      instancesCount: Math.max(0, Number(row.instances_count) || 0),
      disabled: isTrue(row.disabled),
      expiresAt: row.expires_at || null,
      providerCreatedAt: row.created_at || null,
      sourceData,
    });
  }

  const purchases = new Map();
  for (const license of licenses.values()) {
    if (!license.providerOrderId) continue;
    const purchase = purchases.get(license.providerOrderId) ?? {
      orderId: license.providerOrderId,
      email: license.email,
      licenseIds: [],
      licenseCreatedDates: [],
      purchaseDates: [],
      orderDetails: [],
    };
    if (license.providerLicenseId) purchase.licenseIds.push(license.providerLicenseId);
    if (license.providerCreatedAt) purchase.licenseCreatedDates.push(license.providerCreatedAt);
    const purchaseDate = license.sourceData.purchase_date || license.sourceData.purchased_at || license.sourceData.order_date;
    if (purchaseDate) purchase.purchaseDates.push(purchaseDate);
    const orderDetails = Object.fromEntries(["amount", "total", "currency", "total_currency"].filter((key) => license.sourceData[key] != null && license.sourceData[key] !== "").map((key) => [key, license.sourceData[key]]));
    if (Object.keys(orderDetails).length) purchase.orderDetails.push(orderDetails);
    purchases.set(license.providerOrderId, purchase);
  }

  return { customers: [...customers.values()], licenses: [...licenses.values()], purchases: [...purchases.values()] };
}
