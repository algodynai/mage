import type { AgentRun } from "@mage/shared/types";
import { API_BASE, apiFetch as fetch } from "./core";

export async function fetchAgentRuns(agentId: string, conversation: string, signal?: AbortSignal): Promise<AgentRun[] | null> {
  const query = new URLSearchParams({ conversation, limit: "200" });
  const response = await fetch(`${API_BASE}/agents/${encodeURIComponent(agentId)}/agent-runs?${query}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load agent runs");
  return (await response.json() as { items: AgentRun[] }).items;
}
