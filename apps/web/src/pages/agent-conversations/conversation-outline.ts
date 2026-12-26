import { formatElapsedTimer } from "@mage/shared/activity-summary";
import type { AgentConversationDetail, AgentConversationRow } from "@mage/shared/types";
import { agentRunIsLive, agentRunNeedsOk } from "../../components/chat/agent-run-status";
import { conversationTree } from "./conversation-facts";

/** The first agent, then its runs, in outline order. */
export function outlineRows(conversation: AgentConversationDetail) {
  return [{ row: conversation.first, depth: 0 }, ...conversationTree(conversation)
    .map((item) => ({ row: item.run as AgentConversationRow, depth: item.depth }))];
}

/** The deepest run that needs the OK of the user, else the first working row, else the first agent. */
export function defaultRunId(conversation: AgentConversationDetail): string {
  const rows = outlineRows(conversation);
  const needsOk = rows.filter(({ row }) => row.id !== "first" && agentRunNeedsOk(row))
    .sort((a, b) => b.depth - a.depth)[0];
  return (needsOk ?? rows.find(({ row }) => row.status === "working" && !agentRunNeedsOk(row)))?.row.id ?? "first";
}

export const firstName = (name: string | undefined) => name?.trim().split(/\s+/)[0] || "You";

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/** An ended conversation whose report reached the person. A linked gateway does not know it, and a room keeps the answers. */
export function conversationReported(conversation: AgentConversationDetail): boolean {
  const rows = outlineRows(conversation).map((item) => item.row);
  const stopped = rows.some((row) => row.status === "stopped") && !rows.some((row) => row.status === "failed");
  return conversation.endedAt !== undefined && !conversation.origin.gateway && !conversation.origin.room && !!conversation.first.replyPreview && !stopped;
}

/** The facts of the summary line. `working` shows in the accent color. */
export function conversationSummary(conversation: AgentConversationDetail, now: number): { text: string; working?: true }[] {
  const rows = outlineRows(conversation).map((item) => item.row);
  const agents = count(new Set(rows.map((row) => row.agentId)).size, "agent");
  // Nobody gets a report from a linked gateway, or from a room: the answers are in the room.
  const noReport = !!conversation.origin.gateway || !!conversation.origin.room;
  const maxed = conversation.runs.find((run) => run.hop >= conversation.hopLimit);
  const hops = maxed ? [{ text: `${maxed.callerName} and ${maxed.name} used all ${conversation.hopLimit} hops between them` }] : [];
  if (conversation.endedAt === undefined) {
    const working = new Set(rows.filter((row) => row.status === "working").map((row) => row.agentId)).size;
    return [
      { text: `${formatElapsedTimer(now - conversation.startedAt)} so far` }, { text: agents },
      ...(working ? [{ text: `${working} working`, working: true as const }] : []),
      ...(noReport ? [] : [{ text: `you hear back once, from ${conversation.origin.name}` }]),
      ...hops,
    ];
  }
  const time = formatElapsedTimer(conversation.endedAt - conversation.startedAt);
  const failed = rows.some((row) => row.status === "failed");
  // The count names the runs. The first agent is not a run.
  const failedRuns = conversation.runs.filter((row) => row.status === "failed").length;
  const stopped = rows.some((row) => row.status === "stopped");
  return [
    { text: failed ? `Ended in ${time}` : stopped ? `Stopped after ${time}` : `Done in ${time}` },
    { text: agents }, { text: count(rows.length, "run") },
    ...(failedRuns ? [{ text: `${failedRuns} failed` }] : []),
    ...(conversationReported(conversation) ? [{ text: "1 report to you" }] : []),
    ...hops,
  ];
}

export const conversationWorking = (conversation: AgentConversationDetail) =>
  new Set(outlineRows(conversation).filter(({ row }) => agentRunIsLive(row) && row.status === "working").map(({ row }) => row.agentId)).size;
