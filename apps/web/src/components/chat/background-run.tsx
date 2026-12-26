import { A, useNavigate } from "@solidjs/router";
import { createMemo, Show, untrack, type Accessor } from "solid-js";
import type { AgentConversationSource, AgentRun } from "@mage/shared/types";
import { describeSchedule } from "../../lib/schedule-format";
import { Icon } from "../ui/Icon";
import { conversationHref } from "../../pages/agent-conversations/conversation-facts";
import { createChatAgentRuns } from "./chat-agent-runs";
import "./background-run.css";
import "./run-sheet.css";

/** "Schedule" or "Webhook": the word that stands where a person stands in a chat. */
export const sourceKindLabel = (source: AgentConversationSource) => source.kind === "job" ? "Schedule" : "Webhook";

/** "Schedule · Weekdays at 10:15" or "Webhook · deploy-failed". */
export const sourceLabel = (source: AgentConversationSource) =>
  `${sourceKindLabel(source)} · ${source.kind === "job" ? describeSchedule(source.schedule) : source.name}`;

/** Decorative: the text beside it names the schedule or webhook. */
export function SourceAvatar(props: { source: AgentConversationSource }) {
  return <span class="background-run-avatar" aria-hidden="true">
    <Icon name={props.source.kind === "job" ? "clock" : "webhook"} size={10} />
  </span>;
}

/** The link to the run page of the job or webhook run. `agentId` is the first agent. */
export function SourceLink(props: { agentId: string; source: AgentConversationSource; text: string }) {
  return <A class="background-run-link" href={`/chat/${encodeURIComponent(props.agentId)}?run=${encodeURIComponent(props.source.run)}`}
    onClick={(event) => event.stopPropagation()}>{props.text}</A>;
}

/**
 * The agent runs of one background run, for its run page. `key` is the key of the background run.
 * This gateway does not hold the conversation of an agent of a linked gateway, so it reads none.
 */
export function createBackgroundAgentRuns(agentId: string, key: Accessor<string | undefined>) {
  const current = createMemo(key);
  const navigate = useNavigate();
  return createMemo(() => {
    const conversation = current();
    if (conversation === undefined || agentId.includes("@")) return;
    // A run page has no panel, so a run opens on the page of its conversation.
    return untrack(() => ({ ...createChatAgentRuns(agentId, conversation),
      open: (run: AgentRun) => navigate(conversationHref(run.conversationId, run.id)) }));
  });
}

/** It shows when the viewer can see at least one agent run of the background run. */
export function OpenConversationLink(props: { runs: AgentRun[] | undefined }) {
  return <Show when={props.runs?.[0]?.conversationId}>{(conversationId) =>
    <A class="background-run-open" href={conversationHref(conversationId())}>
      <Icon name="bot-message-square" size={14} aria-hidden="true" />Open conversation
    </A>
  }</Show>;
}
