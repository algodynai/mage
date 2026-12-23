import type { GatewayConfig } from "@mage/shared";
import { getActiveTurns } from "./active-turns.js";

export type WorkingAgent = { id: string; name: string };

/** Local agents that are actively running work right now. Extension installs never count. */
export function getWorkingAgents(config: GatewayConfig): WorkingAgent[] {
  const names = new Map(config.agents.map((agent) => [agent.id, agent.name || agent.id]));
  const seen = new Set<string>();
  const result: WorkingAgent[] = [];
  for (const entry of getActiveTurns()) {
    if (entry.kind === "extensionInstall" || !entry.agentId || seen.has(entry.agentId)) continue;
    seen.add(entry.agentId);
    result.push({ id: entry.agentId, name: names.get(entry.agentId) ?? entry.agentId });
  }
  return result;
}
