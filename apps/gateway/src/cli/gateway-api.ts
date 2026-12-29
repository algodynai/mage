import { readEnv, resolveBindHost } from "@mage/shared";

// Agent shells spawn these commands for every call, so the token cache and
// the config loader (fast-glob, js-yaml, Zod schemas) load only when the
// environment does not already answer.
async function resolveBearerToken(): Promise<string | undefined> {
  const envToken = readEnv("MAGE_TOKEN");
  if (envToken) return envToken;
  const { loadCachedToken } = await import("./user-token.js");
  return loadCachedToken()?.token ?? undefined;
}

export async function withAuthHeaders(init?: RequestInit): Promise<RequestInit | undefined> {
  const token = await resolveBearerToken();
  if (!token) return init;
  const headers = new Headers(init?.headers ?? {});
  headers.set("Authorization", `Bearer ${token}`);
  return { ...init, headers };
}

export async function getApiBaseUrl(): Promise<string> {
  const envUrl = readEnv("API_URL");
  if (envUrl) return envUrl;

  const { loadConfig } = await import("../config/index.js");
  const config = loadConfig();
  const host = config.gateway?.host ?? resolveBindHost(config.gateway?.bind);
  const port = config.gateway?.port ?? 4000;
  return `http://${host}:${port}`;
}
