import type {
  RuntimeSubagentListResponse,
  SubagentLogsResponse,
} from "./types";
import { API_BASE, apiFetch as fetch } from "./core";

function chatSubagentPath(agentId: string, runId?: string) {
  return `${API_BASE}/agents/${encodeURIComponent(agentId)}/subagents${runId ? "/" + encodeURIComponent(runId) : ""}`;
}

export async function fetchChatSubagents(agentId: string, conversation: string, signal?: AbortSignal): Promise<RuntimeSubagentListResponse | null> {
  const response = await fetch(`${chatSubagentPath(agentId)}?${new URLSearchParams({ conversation })}`, { signal });
  if (response.status === 404 && (await response.json().catch(() => undefined))?.error === "extension_disabled") return null;
  if (!response.ok) throw new Error("Unable to load subagents");
  return response.json();
}

export async function fetchChatSubagentLogs(agentId: string, runId: string, since: number, signal?: AbortSignal): Promise<SubagentLogsResponse> {
  const response = await fetch(`${chatSubagentPath(agentId, runId)}/logs?since=${since}`, { signal });
  if (!response.ok) throw new Error("Unable to load subagent log");
  return response.json();
}

export async function interruptChatSubagent(agentId: string, runId: string): Promise<void> {
  const response = await fetch(`${chatSubagentPath(agentId, runId)}/interrupt`, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Unable to stop subagent");
}
