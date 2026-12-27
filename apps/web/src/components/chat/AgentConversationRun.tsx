import { createEffect, createSignal, on, onCleanup, type Accessor, type JSX } from "solid-js";
import type { AgentRunDetail as Detail } from "@mage/shared/types";
import { rawAgentId } from "../../api/gateway";
import { fetchAgentConversationRun, fetchAgentRun, stopAgentConversationRun, stopAgentRun } from "../../api/agent-runs";
import { fetchRoomAgentRun, stopRoomAgentRun } from "../../api/rooms";
import { conversationHref } from "../../pages/agent-conversations/conversation-facts";
import { Icon } from "../ui/Icon";
import type { AgentRunStack, OpenAgentRun } from "./agent-run-stack";
import { agentRunIsLive } from "./agent-run-status";
import { AgentRunDetail } from "./AgentRunDetail";

/** Reads the run on top of the stack and keeps it current while it is live. */
export function AgentConversationRun(props: {
  /** The stack that holds the run, and the list below it. */
  state: AgentRunStack & { revision: Accessor<number>; refresh: () => Promise<void>;
    /** The agent of the panel. The room panel and the page have none. */
    agentId?: string };
  entry: OpenAgentRun;
  mode: "simple" | "full";
  canStop: boolean;
  onClose: () => void;
  /** Replaces the read of a stored run: the first agent has none. */
  read?: (signal: AbortSignal) => Promise<Detail | null>;
  /** Replaces the Stop of the run on its agent route. */
  stop?: () => Promise<void>;
  /** The gateway of the run does not answer since then. The loaded detail shows as offline. */
  offlineSince?: number;
  /** The page shows its own outline, so the detail has no Back button. */
  noBack?: boolean;
  takeFocus?: boolean;
  card?: JSX.Element;
  /** Offers "Open conversation". */
  linkConversation?: boolean;
  /** The chat of an agent of a linked gateway. That gateway has the runs, so the agent routes reach them. */
  linkedChat?: boolean;
}) {
  const entry = props.entry;
  // In the chat of a local agent, this gateway holds the copy of a run on a linked gateway under its conversation.
  const conversation = entry.run.gateway && !props.linkedChat ? entry.run.conversationId : undefined;
  const origin = entry.run.origin;
  // A room run is read through the room routes: access to the room decides, not access to the agent.
  // The room is on the gateway that listed the run. `run.gateway` names the computer of the asked agent.
  // An agent ID can contain "@", so the gateway is the part after the last one.
  const chatAgent = props.state.agentId;
  const host = chatAgent?.includes("@") ? chatAgent.slice(chatAgent.lastIndexOf("@") + 1) : undefined;
  const room = entry.run.room ?? (origin?.kind === "room" ? { id: rawAgentId(origin.roomId, host), gateway: host } : undefined);
  const [detail, setDetail] = createSignal<Detail & { canStop?: boolean } | undefined>(entry.detail);
  const [problem, setProblem] = createSignal<"error" | "unavailable">();
  const focusRunId = entry.returnTo;
  entry.returnTo = undefined;
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = 0;
  onCleanup(() => { lifetime.abort(); clearTimeout(timer); });

  async function read() {
    clearTimeout(timer);
    const current = ++reading;
    let next: Detail | null | undefined;
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
      next = await (props.read ? props.read(signal)
        : room ? fetchRoomAgentRun(room, entry.run.id, signal) : conversation
          ? fetchAgentConversationRun(conversation, entry.run.id, signal) : fetchAgentRun(entry.run.agentId, entry.run.id, signal));
    } catch {
      next = undefined;
    }
    if (lifetime.signal.aborted || current !== reading) return;
    const before = detail();
    const wasLive = !!before && agentRunIsLive(before);
    if (next === null) {
      entry.detail = undefined;
      setDetail(undefined);
      return void setProblem("unavailable");
    }
    if (next === undefined) {
      setProblem("error");
      if (wasLive) timer = setTimeout(() => void read(), 3000);
      return;
    }
    entry.detail = next;
    setProblem(undefined);
    setDetail(() => next);
    if (agentRunIsLive(next)) timer = setTimeout(() => void read(), 3000);
    // The last steps can land just after the status, so an ended run is read once more.
    else if (wasLive) timer = setTimeout(() => void read(), 500);
  }
  createEffect(on(props.state.revision, () => void read()));

  const accessOwner = () => {
    const source = detail()?.origin.source;
    if (source) return source.team ? "the team’s" : `the ${source.kind === "job" ? "job" : "webhook"} owner’s`;
    const name = detail()?.user?.name;
    return name ? `${name.trim().split(/\s+/)[0]}’s` : "your";
  };
  const backLabel = () => {
    const parent = props.state.parent();
    return parent ? `Back to ${parent.run.name}’s run` : "Back to Agent Conversations";
  };
  const shown = () => {
    const value = detail();
    return value && props.offlineSince !== undefined
      ? { ...value, gateway: entry.run.gateway, offlineSince: props.offlineSince } : value;
  };
  return <AgentRunDetail run={entry.run} detail={shown()} problem={detail() && problem() === "error" ? undefined : problem()}
    disclosures={entry.disclosures} mode={props.mode} backLabel={props.noBack ? undefined : backLabel()} focusRunId={focusRunId}
    takeFocus={props.takeFocus} card={props.card}
    openHref={props.linkConversation && detail()?.conversationId
      ? conversationHref(detail()!.conversationId, entry.run.id, host) : undefined}
    scrollTop={entry.scrollTop} onScroll={(top) => { entry.scrollTop = top; }}
    onBack={props.state.back} onClose={props.onClose} onRetry={() => { setProblem(undefined); void read(); }}
    onOpenRun={(run) => props.state.push({ ...run, room })}
    // An older linked gateway sends no hop limit and has no stop route.
    onStop={props.canStop && (room ? detail()?.canStop : detail()?.hopLimit !== undefined) ? async () => {
      await (props.stop ? props.stop() : room ? stopRoomAgentRun(room, entry.run.id) : conversation
        ? stopAgentConversationRun(conversation, entry.run.id) : stopAgentRun(entry.run.agentId, entry.run.id));
      await read();
      void props.state.refresh();
    } : undefined}
    footer={room ? <><Icon name="users" size={14} aria-hidden="true" />Everyone in this room can see this run.</>
      : <><Icon name="lock" size={14} aria-hidden="true" />
        Runs with {accessOwner()} access</>} />;
}
