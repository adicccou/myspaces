import { defineConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { OAUTH_2_CLIENT_ID, OAUTH_2_SCOPES } from "./constants";

const polarSandbox = process.env.MYSPACES_POLAR_ENV === "sandbox";
const polarConfig = polarSandbox
  ? {
      apiBaseUrl: "https://sandbox-api.polar.sh",
      organizationId: "9d018324-0c79-4975-9b1b-2e4a77b76939",
      benefitId: "11c90b66-cfed-46f2-9067-9fbff020cf55",
      checkoutUrl: "https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_sTA62cRnnLKkobllD0XezzgKIOJqs5ce3orKM08tK38/redirect",
    }
  : {
      apiBaseUrl: "https://api.polar.sh",
      organizationId: "6fe96b95-73e6-4233-918f-224f00406464",
      benefitId: "2addf068-928f-4c56-b7ed-83372e7df5a1",
      checkoutUrl: "https://buy.polar.sh/polar_cl_bCbeEUAZQ5jnvI69VyeA2w9yhH5QStfmfYUO13rvMPb",
    };

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: (env) => ({
    name: "Tab manager MySpaces",
    action: {
      default_title: "MySpaces",
      default_icon: {
        16: "icon/16.png",
        32: "icon/32.png",
      },
    },
    permissions: ["identity", "storage", "tabs", "tabGroups"],
    host_permissions: [
      "https://api.polar.sh/*",
      ...(polarSandbox ? ["https://sandbox-api.polar.sh/*"] : []),
      "https://api.lemonsqueezy.com/*",
      "https://ehuthmhjbeasojutvkef.supabase.co/*",
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; img-src 'self' data: https://googleusercontent.com https://*.googleusercontent.com;",
    },
    // The Chromium public key preserves Chrome/Brave's extension ID. Firefox
    // rejects the Chromium-only `key` manifest property and needs a stable
    // add-on ID so identity.getRedirectURL() remains constant for OAuth.
    ...(env.browser === "firefox" ? {} : {
      key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmVfLqSwKJGUyXHkVe3Rr3mzc1/ohd9LnVe9fG/WjhHPrBefDyxZ+qN7n6lVy8tg8JurOMzSz7SVk4FU4mJnLmOL00gzZYoVI4btdrLSf+K7kpzLrn9fFVQ7qZj0JtJNzW5vwDFWdobOiw2wA1cHWT/E1AZvL8aORl40nT8mCSddS3/RhvS9GQPX5ePW6As0QpblM8/NSO7EKyDTJcGzLsnoW15Srp+YhM3MumYpNBJQV/pUBP74+ys57MVZnHDBV4Z1S2ivUfo3chJ25CmQ9MIZzTYbFzY43y/wj9VMU3VDltO/iAlN4pWIao9sD+T6rEN/vMtydmPXGjVf/spBXswIDAQAB",
    }),
    browser_specific_settings: {
      gecko: {
        ...(env.browser === "firefox"
          ? { id: "{2455dcc4-6fb2-4fab-8363-1869a63c3d74}" }
          : {}),
        data_collection_permissions: {
          required: ["browsingActivity"],
        },
      },
    },
  }),
  vite: (env) => ({
    plugins: [tailwindcss()],
    define: {
      __MYSPACES_FIREFOX__: JSON.stringify(env.browser === "firefox"),
      __MYSPACES_POLAR_SANDBOX__: JSON.stringify(polarSandbox),
      __MYSPACES_POLAR_API_BASE_URL__: JSON.stringify(polarConfig.apiBaseUrl),
      __MYSPACES_POLAR_ORGANIZATION_ID__: JSON.stringify(polarConfig.organizationId),
      __MYSPACES_POLAR_BENEFIT_ID__: JSON.stringify(polarConfig.benefitId),
      __MYSPACES_POLAR_CHECKOUT_URL__: JSON.stringify(polarConfig.checkoutUrl),
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./"),
      },
    },
  }),
});
