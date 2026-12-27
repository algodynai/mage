import { formatElapsedTimer } from "@mage/shared/activity-summary";
import type { AgentConversation, AgentRun } from "@mage/shared/types";
import { agentRunIsLive } from "../../components/chat/agent-run-status";

export type ConversationStatus = "working" | "done" | "failed" | "stopped";

export function conversationStatus(conversation: AgentConversation): ConversationStatus {
  if (conversation.endedAt === undefined) return "working";
  if (conversation.runs.some((run) => run.status === "failed")) return "failed";
  return conversation.runs.some((run) => run.status === "stopped") ? "stopped" : "done";
}

/** The failed run that no failed run is below. */
function failedRun(conversation: AgentConversation): AgentRun | undefined {
  const parents = new Map(conversation.runs.map((run) => [run.id, run.parentRunId]));
  const above = new Set<string>();
  for (const run of conversation.runs.filter((item) => item.status === "failed")) {
    for (let id = run.parentRunId; id && !above.has(id); id = parents.get(id) ?? null) above.add(id);
  }
  return conversation.runs.find((run) => run.status === "failed" && !above.has(run.id));
}

/** The page of a conversation, with a run selected or without. `gateway` is the linked gateway that listed it. */
export function conversationHref(conversationId: string, runId?: string, gateway?: string) {
  const query = new URLSearchParams({ ...(runId && { run: runId }), ...(gateway && { gateway }) }).toString();
  return `/agent-conversations/${encodeURIComponent(conversationId)}${query ? `?${query}` : ""}`;
}

/** "Thinh in # Launch review · Picker colors", for a conversation that a member started in a room. */
export function roomOriginText({ user, room }: AgentConversation["origin"]) {
  return `${user?.name.trim().split(/\s+/)[0] || "Someone"} in # ${room!.name}${room!.thread ? ` · ${room!.thread}` : ""}`;
}

export type TreeRow = {
  run: AgentRun;
  depth: number;
  /** Levels whose guide line passes this row. */
  lines: number[];
  last: boolean;
};

/** The runs below the first agent, depth first. */
export function conversationTree(conversation: AgentConversation): TreeRow[] {
  const known = new Set(conversation.runs.map((run) => run.id));
  const below = new Map<string | null, AgentRun[]>();
  for (const run of conversation.runs) {
    const parent = run.parentRunId && known.has(run.parentRunId) ? run.parentRunId : null;
    below.set(parent, [...(below.get(parent) ?? []), run]);
  }
  const rows: TreeRow[] = [];
  const walk = (parent: string | null, depth: number, lines: number[]) => {
    const runs = below.get(parent) ?? [];
    runs.forEach((run, index) => {
      const last = index === runs.length - 1;
      rows.push({ run, depth, lines, last });
      walk(run.id, depth + 1, last ? lines : [...lines, depth]);
    });
  };
  walk(null, 1, []);
  return rows;
}

/** The first agent first, then in tree order. */
export function conversationAgents(conversation: AgentConversation) {
  const agents = new Map([[conversation.origin.agentId, conversation.origin.avatar]]);
  for (const { run } of conversationTree(conversation)) if (!agents.has(run.agentId)) agents.set(run.agentId, run.avatar);
  return [...agents].map(([agentId, avatar]) => ({ agentId, avatar }));
}

/** The first agent has no stored run: its status comes from its own live runs. */
export function originStatus(conversation: AgentConversation) {
  const own = conversation.runs.filter((run) => agentRunIsLive(run) && run.parentRunId === null
    && run.callerAgentId === conversation.origin.agentId);
  const names = new Map(own.map((run) => [run.agentId, run.name]));
  return {
    status: "waiting" as const,
    startedAt: conversation.startedAt,
    waitingFor: [...names].map(([agentId, name]) => ({ runId: "", agentId, name })),
  };
}

export type ConversationNote = { text: string; failed?: true };

export function conversationNote(conversation: AgentConversation): ConversationNote {
  const status = conversationStatus(conversation);
  if (status === "working") {
    const agents = conversationAgents(conversation).length;
    const working = new Set(conversation.runs.filter((run) => run.status === "working").map((run) => run.agentId)).size;
    return { text: `${agents} ${agents === 1 ? "agent" : "agents"}${working ? ` · ${working} working` : ""}` };
  }
  if (status === "failed") {
    const run = failedRun(conversation)!;
    const error = run.error?.trim().split("\n")[0];
    return { text: error ? `${run.name} failed: ${error}` : `${run.name} failed`, failed: true };
  }
  if (status === "stopped") {
    const name = conversation.runs.find((run) => run.stoppedBy)?.stoppedBy;
    return { text: name ? `Stopped by ${name}` : "Stopped" };
  }
  const done = `Done in ${formatElapsedTimer(conversation.endedAt! - conversation.startedAt)}`;
  const maxed = conversation.runs.find((run) => run.hop >= conversation.hopLimit);
  return { text: maxed ? `${done} · ${maxed.callerName} and ${maxed.name} used all ${conversation.hopLimit} hops` : done };
}
