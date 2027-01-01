import { apiFetch, httpError } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export type FeatureState = "on" | "off" | "needs_setup";
export type LangfuseField = "publicKey" | "secretKey" | "baseUrl";
export type Features = {
  /** `jobs` and `agents` count the enabled jobs only. */
  scheduler: { state: "on" | "off"; jobs: number; agents: number };
  agentConversations: { state: "on" | "off" };
  subagents: { state: "on" | "off" };
  projects?: { state: "on" | "off"; projects: number; naturalConversations: boolean };
  orchestrator: { state: FeatureState; projects: number; settings: { projects: string[]; concurrency: number } };
  /** Absent on a gateway that cannot be set up from the app. */
  multiUser?: MultiUserFeature;
  langfuse: { state: FeatureState; host: string; settings: { publicKey?: string; secretKeySet: boolean; baseUrl: string; locked: LangfuseField[] } };
};
export type MultiUserFeature =
  | { state: "on" }
  | { state: "off"; webAddress?: string; hasSuperadmin: boolean; linkedGateways: string[]; cliAgents: boolean; googleRedirectUrl?: string };
export type MultiUserSetup = {
  webAddress?: string;
  emailAndPassword: boolean;
  google?: { clientId: string; clientSecret: string };
  allowedDomains?: string[];
};
/** `multiUser` is not a switch feature. */
export type FeatureId = Exclude<keyof Features, "multiUser">;
export type OrchestratorSettings = { projects?: string[]; concurrency?: number };
export type LangfuseSettings = Partial<Record<LangfuseField, string>>;
export type FeatureWrite = { enabled?: boolean; settings?: OrchestratorSettings | LangfuseSettings };

export async function fetchFeatures(gateway?: GatewayName): Promise<Features> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/features"), { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw httpError(response, "Could not load the features.");
  return response.json();
}

/** A write that the gateway or the relay refused. */
export class FeatureError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly issues: string[] = [], message = "") { super(message); }
}

export async function saveFeature<K extends FeatureId>(id: K, body: FeatureWrite, gateway?: GatewayName): Promise<Features[K]> {
  const response = await apiFetch(gatewayApiPath(gateway, `/api/admin/features/${id}`), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000),
  });
  if (response.ok) return response.json();
  const answer = await response.json().catch(() => undefined);
  throw new FeatureError(response.status, answer?.error, answer?.issues, answer?.message);
}

/** Turn multi-user on. This gateway is set up on itself, so the route has no gateway. */
export async function setUpMultiUser(body: MultiUserSetup): Promise<void> {
  const response = await apiFetch("/api/admin/multi-user/setup", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000),
  });
  if (response.ok) return;
  const answer = await response.json().catch(() => undefined);
  throw new FeatureError(response.status, answer?.error, undefined, answer?.message);
}

/** The relay could not reach the linked gateway, or the time limit passed. */
export function isUnreachable(error: unknown): boolean {
  const { status, name } = (error ?? {}) as { status?: number; name?: string };
  return status === 502 || status === 504 || name === "TimeoutError";
}

/** What a person reads after a failed write. `place` names the gateway. */
export function featureErrorText(error: unknown, place: string): string {
  if (isUnreachable(error)) return `Couldn’t reach ${place}.`;
  if (error instanceof FeatureError) {
    if (error.code === "langfuse_refused") return "Langfuse refused the keys.";
    if (error.code === "langfuse_unreachable") return "Langfuse did not answer. Check the server address.";
    if (error.code === "invalid_projects" && error.issues.length) return error.issues.join("\n");
    if ((error.code === "apply_failed" || error.code === "invalid_body") && error.message) return error.message;
    if (error.code === "untrusted_origin") return "Mage doesn’t trust this address. Open Mage at localhost on the server, or set server.baseUrl in mage.json.";
  }
  return "Try again.";
}
