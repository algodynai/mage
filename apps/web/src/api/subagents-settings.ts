import { withRuntimeIcons, type ModelList } from "../desktop-setup/api";
import type { SubagentRuntimeCli, SubagentRuntimeProfile } from "@mage/shared/types";
import { apiFetch, httpError } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export type ModelPick = { model: string; name: string; missing?: boolean };

export type SubagentsSettingsData = {
  available: boolean;
  builtinModels: boolean;
  profiles: SubagentRuntimeProfile[];
  builtin: { provider: string; fast?: ModelPick; strong?: ModelPick }[];
  /** An older linked gateway does not send it, and cannot save a pick. */
  editablePicks?: boolean;
  clis: Record<SubagentRuntimeCli, "installed" | "not-installed" | "unknown">;
};

export async function fetchSubagentsSettings(gateway?: GatewayName): Promise<SubagentsSettingsData> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/subagents"), { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw httpError(response, "Could not load subagent settings.");
  return response.json();
}

export async function saveBuiltinModels(enabled: boolean, gateway?: GatewayName): Promise<void> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/subagents/builtin-models"), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new Error("Couldn't save. Try again.");
}

export async function saveModelPick(provider: string, tier: "fast" | "strong", model: string | null, gateway?: GatewayName): Promise<void> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/subagents/model-picks"), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, tier, model }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new Error("Couldn't save. Try again.");
}

export type ProfileFields = { name?: string; model?: string };

export class InvalidSubagentProfile extends Error {
  constructor(readonly fields: ProfileFields) { super("Invalid profile"); }
}

export function saveSubagentProfile(profile: SubagentRuntimeProfile, gateway?: GatewayName, previousName?: string) {
  return writeProfile(previousName === undefined ? "POST" : "PUT", gateway, previousName, { profile });
}

export function removeSubagentProfile(name: string, gateway?: GatewayName) {
  return writeProfile("DELETE", gateway, name);
}

async function writeProfile(method: string, gateway?: GatewayName, name?: string, data?: object) {
  const query = name === undefined ? "" : `?${new URLSearchParams({ name })}`;
  const response = await apiFetch(gatewayApiPath(gateway, `/api/admin/subagents/profiles${query}`), {
    method,
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
    signal: AbortSignal.timeout(40_000),
  });
  if (response.ok) return;
  const error = await response.json().catch(() => undefined);
  if (error?.error === "invalid_profile" && (error.fields?.name || error.fields?.model)) throw new InvalidSubagentProfile(error.fields);
  throw new Error("Couldn't save. Try again.");
}

export async function fetchSubagentModels(gateway?: GatewayName) {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/subagents/models"), { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error("Could not load models.");
  return withRuntimeIcons(await response.json() as ModelList);
}
