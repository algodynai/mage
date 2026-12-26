import type {
  AgentConversationRunsResponse, AgentConversationsResponse, AgentRun, AgentRunDetail, AskableAgentsResponse, WorkingAgent,
} from "@mage/shared/types";
import { API_BASE, apiFetch as fetch } from "./core";

export async function fetchAgentRuns(agentId: string, conversation: string, signal?: AbortSignal): Promise<{ items: AgentRun[]; working?: WorkingAgent[] } | null> {
  const query = new URLSearchParams({ conversation, limit: "200" });
  const response = await fetch(`${API_BASE}/agents/${encodeURIComponent(agentId)}/agent-runs?${query}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load agent runs");
  return await response.json() as { items: AgentRun[]; working?: WorkingAgent[] };
}

const agentUrl = (agentId: string) => `${API_BASE}/agents/${encodeURIComponent(agentId)}`;

/** All runs the agent asks or is asked, from all conversations. `null` when the gateway has no agent runs. */
export async function fetchAgentRunList(agentId: string, signal?: AbortSignal): Promise<AgentRun[] | null> {
  const response = await fetch(`${agentUrl(agentId)}/agent-runs?limit=200`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load agent runs");
  return (await response.json() as { items?: AgentRun[] }).items ?? [];
}

/** `null` when the run does not exist or the user cannot use the agent. */
export async function fetchAgentRun(agentId: string, runId: string, signal?: AbortSignal): Promise<AgentRunDetail | null> {
  const response = await fetch(`${agentUrl(agentId)}/agent-runs/${encodeURIComponent(runId)}`, { signal });
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error("Unable to load the agent run");
  return await response.json() as AgentRunDetail;
}

export async function stopAgentRun(agentId: string, runId: string): Promise<void> {
  const response = await fetch(`${agentUrl(agentId)}/agent-runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  if (!response.ok) throw new Error("Unable to stop the agent run");
}

/** `null` when the gateway has no such route. */
export async function fetchAskableAgents(agentId: string, signal?: AbortSignal): Promise<AskableAgentsResponse | null> {
  const response = await fetch(`${agentUrl(agentId)}/askable-agents`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load the agents to ask");
  return await response.json() as AskableAgentsResponse;
}

export type AgentConversationPages = { conversations: AgentConversationsResponse; runs: AgentConversationRunsResponse };
export type AgentConversationQuery = { agent?: string; q?: string; before?: string };

/** One page of the Agent Conversations page. `null` when Natural conversations is off for the user. */
export async function fetchAgentConversationPage<View extends keyof AgentConversationPages>(
  view: View, query: AgentConversationQuery, signal?: AbortSignal,
): Promise<AgentConversationPages[View] | null> {
  const search = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]));
  const path = view === "runs" ? "agent-conversations/runs" : "agent-conversations";
  const response = await fetch(`${API_BASE}/${path}${search.size ? `?${search}` : ""}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load agent conversations");
  return await response.json() as AgentConversationPages[View];
}
