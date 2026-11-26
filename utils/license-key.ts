declare const __MYSPACES_POLAR_API_BASE_URL__: string;
declare const __MYSPACES_POLAR_ORGANIZATION_ID__: string;
declare const __MYSPACES_POLAR_BENEFIT_ID__: string;

const POLAR_ORGANIZATION_ID = __MYSPACES_POLAR_ORGANIZATION_ID__;
const MYSPACES_LICENSE_BENEFIT_ID = __MYSPACES_POLAR_BENEFIT_ID__;

type PolarLicenseKey = {
  benefit_id?: string;
  expires_at?: string | null;
  status?: string;
};

async function checkPolarLicenseKey(licenseKey: string): Promise<boolean | null> {
  const response = await fetch(`${__MYSPACES_POLAR_API_BASE_URL__}/v1/customer-portal/license-keys/validate`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      key: licenseKey,
      organization_id: POLAR_ORGANIZATION_ID,
      benefit_id: MYSPACES_LICENSE_BENEFIT_ID,
    }),
  });

  if (!response.ok) return response.status === 404 || response.status === 422 ? null : false;

  const license = (await response.json()) as PolarLicenseKey;
  const isUnexpired = !license.expires_at || Date.parse(license.expires_at) > Date.now();
  return license.status === "granted" &&
    license.benefit_id === MYSPACES_LICENSE_BENEFIT_ID &&
    isUnexpired;
}

async function checkExistingLemonSqueezyLicenseKey(licenseKey: string): Promise<boolean> {
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const activatedResponse = await fetch("https://api.lemonsqueezy.com/v1/licenses/activate", {
    method: "POST",
    headers,
    body: new URLSearchParams({ license_key: licenseKey, instance_name: "MySpaces" }),
  });
  const activatedData = await activatedResponse.json();
  if (activatedData.activated) return true;

  const validatedResponse = await fetch("https://api.lemonsqueezy.com/v1/licenses/validate", {
    method: "POST",
    headers,
    body: new URLSearchParams({ license_key: licenseKey }),
  });
  const validatedData = await validatedResponse.json();
  return validatedData.license_key?.status === "active";
}

export async function checkLicenseKey(licenseKey: string): Promise<boolean> {
  const normalizedKey = licenseKey.trim();
  if (!normalizedKey) return false;

  try {
    const polarResult = await checkPolarLicenseKey(normalizedKey);
    if (polarResult !== null) return polarResult;
  } catch {
    // Try existing Lemon Squeezy keys as a compatibility path for prior buyers.
  }

  try {
    return await checkExistingLemonSqueezyLicenseKey(normalizedKey);
  } catch {
    return false;
  }
}
