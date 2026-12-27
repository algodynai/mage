import { apiFetch, httpError } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export type AgentConversationsSettingsData = { hopLimit: number };

export async function fetchAgentConversationsSettings(gateway?: GatewayName): Promise<AgentConversationsSettingsData> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/agent-conversations"), { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw httpError(response, "Could not load the Agent Conversations settings.");
  return response.json();
}

export async function saveHopLimit(hopLimit: number, gateway?: GatewayName): Promise<void> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/agent-conversations"), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hopLimit }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new Error("Couldn't save. Try again.");
}
