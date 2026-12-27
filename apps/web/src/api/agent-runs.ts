import type {
  AgentConversationDetail, AgentConversationRunsResponse, AgentConversationsResponse, AgentConversationSummary, AgentRun, AgentRunDetail,
  AskableAgentsResponse, WorkingAgent,
} from "@mage/shared/types";
import { API_BASE, apiFetch as fetch } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export async function fetchAgentRuns(agentId: string, conversation: string, signal?: AbortSignal): Promise<{ items: AgentRun[]; working?: WorkingAgent[]; conversations?: AgentConversationSummary[] } | null> {
  const query = new URLSearchParams({ conversation, limit: "200" });
  const response = await fetch(`${API_BASE}/agents/${encodeURIComponent(agentId)}/agent-runs?${query}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load agent runs");
  return await response.json() as { items: AgentRun[]; working?: WorkingAgent[]; conversations?: AgentConversationSummary[] };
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
/** `tree: "visible"` is for the conversation page: the run names no hidden agent above or below it. */
export async function fetchAgentRun(agentId: string, runId: string, signal?: AbortSignal, tree?: "visible"): Promise<AgentRunDetail | null> {
  const response = await fetch(`${agentUrl(agentId)}/agent-runs/${encodeURIComponent(runId)}${tree ? `?tree=${tree}` : ""}`, { signal });
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error("Unable to load the agent run");
  return await response.json() as AgentRunDetail;
}

const conversationRunUrl = (conversationId: string, runId: string, gateway?: GatewayName) =>
  gatewayApiPath(gateway, `/api/agent-conversations/${encodeURIComponent(conversationId)}/runs/${encodeURIComponent(runId)}`);

/** A run of one conversation, for a run on a linked gateway: its asked agent has no local route. */
export async function fetchAgentConversationRun(conversationId: string, runId: string, signal?: AbortSignal, gateway?: GatewayName): Promise<AgentRunDetail | null> {
  const response = await fetch(conversationRunUrl(conversationId, runId, gateway), { signal });
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error("Unable to load the agent run");
  return await response.json() as AgentRunDetail;
}

export async function stopAgentConversationRun(conversationId: string, runId: string, gateway?: GatewayName): Promise<void> {
  const response = await fetch(`${conversationRunUrl(conversationId, runId, gateway)}/stop`, { method: "POST" });
  if (!response.ok) throw new Error("Unable to stop the agent run");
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

/** A 404, or for a linked gateway the answer of the relay after the last link is gone. */
async function notThere(response: Response, gateway: GatewayName): Promise<boolean> {
  if (response.status === 404) return true;
  if (!gateway || response.status !== 403) return false;
  return (await response.clone().json().catch(() => undefined) as { error?: string } | undefined)?.error === "relay_unavailable";
}

export type AgentConversationPages = { conversations: AgentConversationsResponse; runs: AgentConversationRunsResponse };
export type AgentConversationQuery = { agent?: string; q?: string; before?: string };

/**
 * One page of the Agent Conversations page. `null` when Natural conversations is off for the user. A linked
 * `gateway` lists what started there, and `null` also means that it has no such route or no link.
 */
export async function fetchAgentConversationPage<View extends keyof AgentConversationPages>(
  view: View, query: AgentConversationQuery, signal?: AbortSignal, gateway?: GatewayName,
): Promise<AgentConversationPages[View] | null> {
  const search = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]));
  if (gateway) search.set("started", "here");
  const path = view === "runs" ? "agent-conversations/runs" : "agent-conversations";
  const response = await fetch(gatewayApiPath(gateway, `${API_BASE}/${path}${search.size ? `?${search}` : ""}`), { signal });
  if (await notThere(response, gateway)) return null;
  if (!response.ok) throw new Error("Unable to load agent conversations");
  return await response.json() as AgentConversationPages[View];
}

const conversationUrl = (id: string, gateway?: GatewayName) =>
  gatewayApiPath(gateway, `${API_BASE}/agent-conversations/${encodeURIComponent(id)}`);

/** `null` when the conversation does not exist or the user cannot see it. `gateway`: the linked home gateway. */
export async function fetchAgentConversation(id: string, signal?: AbortSignal, timeline?: boolean, gateway?: GatewayName): Promise<AgentConversationDetail | null> {
  const response = await fetch(`${conversationUrl(id, gateway)}${timeline ? "?view=timeline" : ""}`, { signal });
  if (await notThere(response, gateway)) return null;
  if (!response.ok) throw new Error("Unable to load the conversation");
  return await response.json() as AgentConversationDetail;
}

/** The part of the first agent, in the shape of a run detail. */
export async function fetchAgentConversationFirst(id: string, signal?: AbortSignal, gateway?: GatewayName): Promise<AgentRunDetail | null> {
  const response = await fetch(`${conversationUrl(id, gateway)}/first`, { signal });
  if (await notThere(response, gateway)) return null;
  if (!response.ok) throw new Error("Unable to load the first agent");
  return await response.json() as AgentRunDetail;
}

export async function stopAgentConversation(id: string, gateway?: GatewayName): Promise<void> {
  const response = await fetch(`${conversationUrl(id, gateway)}/stop`, { method: "POST" });
  if (!response.ok) throw new Error("Unable to stop the conversation");
}
