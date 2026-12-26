import { createMemo, For, Show } from "solid-js";
import { formatElapsedTimer } from "@mage/shared/activity-summary";
import type { AgentConversation, AgentRun } from "@mage/shared/types";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { RoomPersonAvatar } from "../../components/rooms/RoomAgentAvatar";
import { Icon } from "../../components/ui/Icon";
import { SourceAvatar, SourceLink, sourceLabel } from "../../components/chat/background-run";
import { ThreadWorking } from "../../components/chat/ThreadWorking";
import { AgentRunStatus, agentRunStates } from "../../components/chat/agent-run-status";
import { agentRunClock, agentRunDay, daysAgo } from "../../components/chat/agent-run-time";
import {
  conversationAgents, conversationNote, conversationStatus, conversationTree, originStatus, type ConversationStatus,
} from "./conversation-facts";

const headingDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const headingDateWithYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The group of an ended conversation is the day of its end. A date group is keyed by the start of that day. */
function groupOf(conversation: AgentConversation): string {
  if (conversation.endedAt === undefined) return "running";
  const days = daysAgo(conversation.endedAt);
  return days <= 0 ? "today" : days < 7 ? "week" : String(new Date(conversation.endedAt).setHours(0, 0, 0, 0));
}

function groupLabel(group: string): string {
  if (group === "running") return "Running now";
  if (group === "today") return "Earlier today";
  if (group === "week") return "Earlier this week";
  const day = Number(group);
  return (new Date(day).getFullYear() === new Date().getFullYear() ? headingDate : headingDateWithYear).format(day);
}

function ConversationGlyph(props: { status: ConversationStatus }) {
  return <span class="agent-conversations-page-glyph" data-status={props.status} role="img" aria-label={agentRunStates[props.status].label}>
    <Show when={agentRunStates[props.status].icon} fallback={<ThreadWorking decorative />}>
      {(icon) => <Icon name={icon()} size={16} aria-hidden="true" />}
    </Show>
  </span>;
}

export type ConversationListProps = {
  conversations: AgentConversation[];
  /** More pages follow, so the last group is not complete. */
  more: boolean;
  /** A filter or a search applies. */
  filtered: boolean;
  userName?: string;
  now: number;
  /** The open run, and whether an entry or a tree row opened it. */
  open?: { runId: string; from: "entry" | "row" };
  onOpenEntry: (conversation: AgentConversation, target: HTMLElement) => void;
  onOpenRun: (run: AgentRun, target: HTMLElement) => void;
};

/** The Conversations view: running ones first, then the ended ones by the day of their end. */
export function ConversationList(props: ConversationListProps) {
  // Keys are strings, so a new read keeps the elements, and with them the focus and the scroll position.
  const byId = createMemo(() => new Map(props.conversations.map((item) => [item.id, item])));
  const groups = createMemo(() => [...new Set(props.conversations.map(groupOf))]);
  const idsOf = (group: string) => props.conversations.filter((item) => groupOf(item) === group).map((item) => item.id);
  const complete = (group: string) => !props.more || groups().at(-1) !== group;
  const nothingRunning = () => !props.filtered && !groups().includes("running");

  return <>
    <Show when={nothingRunning()}>
      <section class="agent-conversations-page-group" aria-label="Running now">
        <div class="agent-conversations-page-group-head"><h2>Running now</h2></div>
        <div class="agent-conversations-page-empty">
          <p><b>Nothing running right now.</b> When one agent asks another, their conversation shows up here while it works.</p>
        </div>
      </section>
    </Show>
    <For each={groups()}>{(group) =>
      <section class="agent-conversations-page-group" aria-label={groupLabel(group)}>
        <div class="agent-conversations-page-group-head">
          <h2>{groupLabel(group)}</h2>
          <Show when={complete(group)}><span>{idsOf(group).length}</span></Show>
        </div>
        <div class="agent-conversations-page-entries">
          <For each={idsOf(group)}>{(id) =>
            <Show when={byId().get(id)}>{(conversation) =>
              <ConversationEntry {...props} conversation={conversation()} dated={!["running", "today", "week"].includes(group)} />
            }</Show>
          }</For>
        </div>
      </section>
    }</For>
  </>;
}

function ConversationEntry(props: ConversationListProps & { conversation: AgentConversation; dated: boolean }) {
  let title!: HTMLButtonElement;
  const conversation = () => props.conversation;
  const status = () => conversationStatus(conversation());
  const agents = createMemo(() => conversationAgents(conversation()));
  const note = createMemo(() => conversationNote(conversation()));
  const rows = createMemo(() => new Map(conversationTree(conversation()).map((row) => [row.run.id, row])));
  const time = () => {
    const end = conversation().endedAt;
    if (end === undefined) return formatElapsedTimer(props.now - conversation().startedAt);
    return props.dated || daysAgo(end) <= 0 ? agentRunClock(end) : agentRunDay(end);
  };
  const isOpen = () => props.open?.from === "entry" && conversation().runs.some((run) => run.id === props.open!.runId);
  // A room conversation names the member who started it, who is not always the viewer.
  const person = () => conversation().origin.room ? conversation().origin.user : { name: props.userName ?? "You", image: undefined };
  const who = () => {
    const origin = conversation().origin;
    const room = origin.room;
    if (room) return `${origin.user?.name.trim().split(/\s+/)[0] || "Someone"} in # ${room.name}${room.thread ? ` · ${room.thread}` : ""}`;
    return `${props.userName?.trim().split(/\s+/)[0] || "You"} in ${origin.name}${origin.place ? ` · ${origin.place}` : ""}`;
  };

  return <article class="agent-conversations-page-entry" classList={{ "agent-conversations-page-open": isOpen() }}
    onClick={() => props.onOpenEntry(conversation(), title)}>
    <div class="agent-conversations-page-top">
      <ConversationGlyph status={status()} />
      <h3>
        <button ref={title} type="button" data-focus={`entry:${conversation().id}`} aria-current={isOpen() || undefined}
          onClick={(event) => { event.stopPropagation(); props.onOpenEntry(conversation(), title); }}>{conversation().title}</button>
      </h3>
      <span class="agent-conversations-page-stack" aria-hidden="true">
        <For each={agents().slice(0, 5)}>{(agent) =>
          <span class="agent-conversations-page-avatar" style={{ "--size": "22px" }}><AgentAvatarFill agentId={agent.agentId} avatar={agent.avatar} /></span>
        }</For>
        <Show when={agents().length > 5}><em>+{agents().length - 5}</em></Show>
      </span>
      <span class="agent-conversations-page-time">{time()}</span>
    </div>
    <div class="agent-conversations-page-meta">
      <Show when={conversation().origin.source} fallback={
        <span class="agent-conversations-page-who">
          <span aria-hidden="true"><RoomPersonAvatar name={person()?.name ?? "Someone"} image={person()?.image} size={16} /></span>
          {who()}
        </span>
      }>{(source) =>
        <span class="agent-conversations-page-who">
          <SourceAvatar source={source()} />
          <SourceLink agentId={conversation().origin.agentId} source={source()} text={sourceLabel(source())} />
        </span>
      }</Show>
      <span aria-hidden="true">·</span>
      <span classList={{ "agent-conversations-page-failed": note().failed }}>{note().text}</span>
    </div>
    <Show when={status() === "working"}>
      <ul class="agent-conversations-page-tree" role="list">
        <li>
          <div class="agent-conversations-page-row" style={{ "--depth": 0 }}>
            <span />
            <span class="agent-conversations-page-avatar" style={{ "--size": "20px" }} aria-hidden="true">
              <AgentAvatarFill agentId={conversation().origin.agentId} avatar={conversation().origin.avatar} />
            </span>
            <b>{conversation().origin.name}</b>
            <AgentRunStatus run={originStatus(conversation())} now={props.now} />
            <span class="agent-conversations-page-task">{conversation().request}</span>
            <time>{agentRunClock(conversation().startedAt)}</time>
          </div>
        </li>
        <For each={[...rows().keys()]}>{(id) =>
          <Show when={rows().get(id)}>{(row) =>
            <li>
              <button type="button" class="agent-conversations-page-row" style={{ "--depth": row().depth }} data-run-id={id}
                data-focus={`run:${id}`} classList={{ "agent-conversations-page-open": props.open?.from === "row" && props.open.runId === id }}
                aria-current={(props.open?.from === "row" && props.open.runId === id) || undefined}
                onClick={(event) => { event.stopPropagation(); props.onOpenRun(row().run, event.currentTarget); }}>
                <span class="agent-conversations-page-guides" aria-hidden="true">
                  <For each={row().lines.filter((level) => level > 0)}>{(level) => <i style={{ "--level": level }} />}</For>
                  <Show when={row().depth > 0}><i class={row().last ? "elbow" : "tee"} style={{ "--level": row().depth }} /></Show>
                </span>
                <span class="agent-conversations-page-avatar" style={{ "--size": "20px" }} aria-hidden="true">
                  <AgentAvatarFill agentId={row().run.agentId} avatar={row().run.avatar} />
                </span>
                <b>{row().run.name}</b>
                <AgentRunStatus run={row().run} now={props.now} />
                <span class="agent-conversations-page-task">{row().run.task}</span>
                <time>{agentRunClock(row().run.startedAt)}</time>
              </button>
            </li>
          }</Show>
        }</For>
      </ul>
    </Show>
  </article>;
}
