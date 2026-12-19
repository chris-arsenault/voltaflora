export interface VoltafloraRuntimeConfig {
  apiBaseUrl?: string;
  mcpUrl?: string;
  synthBaseUrl?: string;
  marketBaseUrl?: string;
  authIssuer?: string;
  authDomain?: string;
  cognitoClientId?: string;
}

declare global {
  interface Window {
    __APP_CONFIG__?: VoltafloraRuntimeConfig;
  }
}

function clean(value?: string): string | undefined {
  let trimmed = value?.trim() ?? "";
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  return trimmed || undefined;
}

function pickStr(primary?: string, fallback?: string, def = ""): string {
  return clean(primary) ?? clean(fallback) ?? def;
}

export function getCatalogConfig() {
  const runtime = typeof window === "undefined" ? undefined : window.__APP_CONFIG__;
  const env = import.meta.env as Record<string, string | undefined>;
  const origin = typeof window === "undefined" ? "http://localhost:5173" : window.location.origin;
  const synthBaseUrl = pickStr(runtime?.synthBaseUrl, env.VITE_SYNTH_BASE_URL, clean(origin));

  return {
    apiBaseUrl: pickStr(runtime?.apiBaseUrl, env.VITE_API_BASE_URL),
    mcpUrl: pickStr(runtime?.mcpUrl, env.VITE_MCP_URL),
    synthBaseUrl,
    marketBaseUrl: pickStr(
      runtime?.marketBaseUrl,
      env.VITE_MARKET_BASE_URL,
      `${synthBaseUrl}/seedbank`
    ),
    authIssuer: pickStr(runtime?.authIssuer, env.VITE_AUTH_ISSUER),
    authDomain: pickStr(runtime?.authDomain, env.VITE_AUTH_DOMAIN),
    cognitoClientId: pickStr(runtime?.cognitoClientId, env.VITE_COGNITO_CLIENT_ID),
  };
}

export function hasCatalogApi(): boolean {
  return Boolean(getCatalogConfig().apiBaseUrl);
}

export function hasCognitoAuth(): boolean {
  const cfg = getCatalogConfig();
  return Boolean(cfg.authIssuer && cfg.authDomain && cfg.cognitoClientId);
}

export function buildUseInVoltafloraUrl(
  slug: string,
  options?: { componentSha256?: string; targetKind?: string }
): string {
  const cfg = getCatalogConfig();
  const base = cfg.synthBaseUrl || "https://voltaflora.ahara.io";
  const url = new URL(base + "/");
  url.searchParams.set("open", slug);
  if (options?.componentSha256) url.searchParams.set("component", options.componentSha256);
  if (options?.targetKind) url.searchParams.set("target", options.targetKind);
  return url.toString();
}

export function buildMarketplaceItemUrl(slug: string): string {
  const cfg = getCatalogConfig();
  const base = cfg.marketBaseUrl || "https://voltaflora.ahara.io/seedbank";
  return `${base}/items/${encodeURIComponent(slug)}`;
}
