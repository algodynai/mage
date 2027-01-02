import type { LeadDefault, LeadModel } from "@mage/shared/types";
import { withRuntimeIcons, type ModelList } from "../desktop-setup/api";
import { apiFetch } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";
import { linkedAway } from "./rooms";

export type NewProjectOptions = { chooseFolder: boolean; leads: { id: string; name: string }[] };
export type CreatedProject = { id: string; leadAgentId: string; threadId: string };

/** The gateway gave no answer. */
export class NoAnswer extends Error {}
/** The gateway refused. The message is a sentence of the gateway, or empty when it gave none. */
export class Refused extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

export async function ask<T>(gateway: GatewayName, path: string, init: RequestInit): Promise<T> {
  const response = await apiFetch(gatewayApiPath(gateway, path), init).catch(() => { throw new NoAnswer(); });
  const body = await response.json().catch(() => undefined) as (T & { error?: string }) | undefined;
  if (response.ok && body) return body;
  const error = body?.error;
  if (response.ok || [502, 503, 504].includes(response.status) || (error && linkedAway.includes(error))) throw new NoAnswer();
  // A sentence has words. One word alone, or words joined by "_", is a code.
  throw new Refused(error && /\s/.test(error) ? error : "", response.status);
}

export const fetchNewProject = (gateway: GatewayName) =>
  ask<NewProjectOptions>(gateway, "/api/projects/new", { signal: AbortSignal.timeout(20_000) });

export const createProject = (gateway: GatewayName, body: { title: string; lead: string; folder?: string; leadModel?: LeadModel }) =>
  ask<CreatedProject>(gateway, "/api/projects", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

/** The models that this person can give a Lead, and what the Lead uses now. The read can start each CLI. */
export async function fetchLeadModels(gateway: GatewayName, lead: string) {
  const list = await ask<ModelList & { leadDefault: LeadDefault }>(gateway, `/api/projects/models?lead=${encodeURIComponent(lead)}`,
    { signal: AbortSignal.timeout(60_000) });
  return { models: withRuntimeIcons(list), leadDefault: list.leadDefault };
}

/** `null` removes the setting, so the project follows its Lead. The gateway can read a CLI again to check it. */
export const changeLeadModel = (gateway: GatewayName, projectId: string, leadModel: LeadModel | null) =>
  ask<{ leadModel?: LeadModel; leadDefault: LeadDefault }>(gateway, `/api/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leadModel }),
    signal: AbortSignal.timeout(60_000),
  });
