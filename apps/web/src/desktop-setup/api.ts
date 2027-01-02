import type { DesktopSetupState, ModelSource } from "@mage/shared/types";
import { apiFetch } from "../api/core";
import { gatewayApiPath, type GatewayName } from "../api/gateway";

export class SetupError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/**
 * The link that the page of a linked gateway read first, for each relayed path prefix. Another gateway can get the
 * same name while the page is open, so each later call names this link and the relay refuses a newer one.
 */
const links = new Map<string, string>();
const linkOf = (path: string) => /^relay\/gateways\/[^/]+\//.exec(path)?.[0];
/** A page that opens reads the link of `gateway` again. */
export const forgetLink = (gateway: GatewayName) => { links.delete(linkOf(modelAccessPath(gateway, "model-access")) ?? ""); };

async function setupRequest(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<Response> {
  const relayed = linkOf(path);
  const link = relayed === undefined ? undefined : links.get(relayed);
  const headers = { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(link ? { "x-mage-link": link } : {}) };
  const response = await apiFetch(`/api/${path}`, {
    method, signal,
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answered = response.headers.get("x-mage-link");
  if (relayed !== undefined && answered && !links.has(relayed)) links.set(relayed, answered);
  if (!response.ok) {
    const reply = await response.json().catch(() => null);
    throw new SetupError(reply?.error ?? "request_failed", reply?.message ?? "The request failed. Try again.");
  }
  return response;
}

export async function request<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await setupRequest(path, method, body, signal)).json();
}

export const readSetup = () => request<DesktopSetupState>("desktop-setup");
export type SetupUpdate = Partial<DesktopSetupState> & { retryOf?: string };
export const saveSetup = (body: SetupUpdate) => request<DesktopSetupState>("desktop-setup", "PUT", body);

export type Model = { provider: string; model: string; name: string; source: ModelSource; runtime?: string; runtimeName?: string; runtimeIcon?: string; credentialType: "oauth" | "api_key"; native?: true; ready: boolean; free: boolean };
export type Attempt = { provider: string; handle: string; state: "waiting-browser" | "waiting-code" | "done" | "failed" | "cancelled"; message?: string;
  /** Multi-user gateways only: the sign-in page that the superadmin opens, and the code to type there. */
  authUrl?: string; userCode?: string };
export type CliRuntime = { id: string; name: string; detected: boolean; installed: boolean; enabled: boolean; version?: string };
export type Access = { owned: { providerId: string; type: string; name: string; keyHint?: string; status?: "ok" | "expired" }[]; cliRuntimes: CliRuntime[]; attempts: Attempt[]; apiKeyProviders: { id: string; name: string }[] };
/** A model access path of this gateway or of a linked one, as `request` takes it. */
export const modelAccessPath = (gateway: GatewayName, path: string) => gatewayApiPath(gateway, `/api/${path}`).slice("/api/".length);
export const readAccess = async (gateway?: GatewayName): Promise<Access> => (await setupRequest(modelAccessPath(gateway, "model-access"), "GET", undefined, AbortSignal.timeout(8_000))).json();
export const signOutProvider = async (provider: string, gateway?: GatewayName) => {
  await setupRequest(modelAccessPath(gateway, `model-access/${encodeURIComponent(provider)}`), "DELETE", undefined, AbortSignal.timeout(8_000));
};
/** The gateway sends each CLI's icon once in `runtimeIcons`; each of its rows gets it here. */
export type ModelList = { models: Model[]; runtimeIcons?: Record<string, string> };
export function withRuntimeIcons({ models, runtimeIcons = {} }: ModelList): Model[] {
  const icons = new Map(Object.entries(runtimeIcons));
  return models.map((row) => {
    const runtimeIcon = row.runtime ? icons.get(row.runtime) : undefined;
    return runtimeIcon ? { ...row, runtimeIcon } : row;
  });
}
export const readModels = async () => {
  const response = await setupRequest("model-access/models", "GET", undefined, AbortSignal.timeout(8_000));
  return withRuntimeIcons(await response.json() as ModelList);
};
export function modelKey(model: Pick<Model, "provider" | "model"> & Partial<Pick<Model, "source" | "runtime">>) {
  const key = [model.source, model.provider, model.model];
  if (model.runtime) key.push(model.runtime);
  return JSON.stringify(key);
}

const sourceOrder: ModelSource[] = ["owned", "environment"];
export function resolveModelChoice(models: Model[], choice: { provider?: string; model: string; source?: ModelSource; runtime?: string }, authMode?: "oauth" | "api_key" | "proxy") {
  const matches = models.filter((row) => row.provider === choice.provider && row.model === choice.model && row.runtime === choice.runtime);
  if (choice.source || choice.runtime) return matches.find((row) => !choice.source || row.source === choice.source);
  for (const source of sourceOrder) {
    const match = matches.find((row) => row.source === source && (authMode === "api_key" ? row.credentialType === "api_key" && !row.native
      : authMode === "oauth" ? row.credentialType === "oauth" : true));
    if (match) return match;
  }
}
export const errorText = (error: unknown) => error instanceof SetupError ? error.message : "The request failed. Try again.";
