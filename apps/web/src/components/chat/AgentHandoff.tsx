import { conversationHref } from "../../pages/agent-conversations/conversation-facts";
import { A } from "@solidjs/router";
import { formatElapsedTimer } from "@mage/shared/activity-summary";
import { createEffect, createMemo, createSignal, For, Index, onCleanup, Show } from "solid-js";
import type { DeviceAskDetails } from "@mage/shared";
import type { AgentConversationSummary, AgentReport, AgentRun, FeedToolCall, WorkingAgent } from "@mage/shared/types";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { Icon } from "../ui/Icon";
import { ThreadWorking } from "./ThreadWorking";
import { AssistantText } from "./ChatBlocks";
import { firstLine } from "./subagent-gist";
import { agentRunNeedsOk, agentRunShownStatus, agentRunStates as runStates, agentRunStatusText } from "./agent-run-status";
import { escapeHidden } from "./escape-hidden";
import "./AgentConversations.css";


/** The handed-off runs of one answer. A sync wait of the running turn is not a handoff yet. */
export function handedOffRuns(calls: readonly FeedToolCall[], byCall: ReadonlyMap<string, AgentRun> | undefined, turnRunning: boolean): AgentRun[] {
  const runs = new Map<string, AgentRun>();
  for (const call of calls) {
    const run = byCall?.get(call.id);
    if (!run?.handedOff) continue;
    const mode = (call.arguments as { mode?: unknown } | undefined)?.mode;
    if (turnRunning && mode !== "async") continue;
    runs.set(run.id, run);
  }
  return [...runs.values()];
}

/** The gateway sets `offlineSince` only while the run is live and its gateway is not connected. */
const offline = (run: AgentRun) => run.offlineSince !== undefined;

/** The conversation that holds some of the "Asked" rows, and what waits for the user in it. */
export type AskedConversation = AgentConversationSummary & { needsOk?: string };

function conversationFacts(conversation: AskedConversation): string {
  const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
  const agents = count(conversation.agents, "agent");
  if (conversation.needsOk) return `${agents} · ${conversation.needsOk}`;
  if (conversation.endedAt === undefined) return conversation.working ? `${agents} · ${conversation.working} working` : agents;
  return `Done in ${formatElapsedTimer(conversation.endedAt - conversation.startedAt)} · ${agents} · ${count(conversation.runs, "run")}`;
}

export function AskedRows(props: { runs: AgentRun[]; open?: (run: AgentRun, trigger: HTMLElement) => void; openId?: string;
  /** Without it, there is no "Open conversation". */
  conversations?: (AskedConversation & { gateway?: string })[] }) {
  const linked = () => props.conversations?.filter((conversation) => props.runs.some((run) => run.conversationId === conversation.id)) ?? [];
  const [now, setNow] = createSignal(Date.now());
  const working = createMemo(() => props.runs.some((run) => run.status === "working" && !offline(run)));
  createEffect(() => {
    if (!working()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const row = (run: () => AgentRun) => <>
    <span class="feed-asked-glyph" role="img" aria-label={offline(run()) ? "Offline" : runStates[agentRunShownStatus(run())].label}>
      <Show when={offline(run()) ? "wifi-off" as const : runStates[agentRunShownStatus(run())].icon} fallback={<ThreadWorking decorative />}>
        {(icon) => <Icon name={icon()} size={15} aria-hidden="true" />}
      </Show>
    </span>
    <span class="feed-agent-avatar" aria-hidden="true"><AgentAvatarFill agentId={run().agentId} avatar={run().avatar} /></span>
    <span class="feed-asked-text" title={run().task}>Asked <b>{run().name}</b> <span class="feed-asked-task">· {run().task}</span></span>
    <span class="feed-asked-status">{offline(run()) ? `${run().gateway} is offline` : agentRunStatusText(run(), now())}</span>
  </>;
  return <><ul class="feed-asked" role="list">
    <Index each={props.runs}>{(run) => <li data-status={agentRunShownStatus(run())} data-needs-ok={agentRunNeedsOk(run()) ? "" : undefined} data-offline={offline(run()) ? "" : undefined}>
      <Show when={props.open} fallback={row(run)}>
        <button type="button" class="feed-asked-open" data-run-id={run().id} aria-current={props.openId === run().id ? "true" : undefined}
          onClick={(event) => props.open?.(run(), event.currentTarget)}>{row(run)}</button>
      </Show>
    </li>}</Index>
  </ul>
  <Index each={linked()}>{(conversation) => <p class="feed-asked-conversation">
    <A class="agent-conversations-open" href={conversationHref(conversation().id, undefined, conversation().gateway)}>
      <Icon name="bot-message-square" size={14} aria-hidden="true" />Open conversation
    </A>
    <span>{conversationFacts(conversation())}</span>
  </p>}</Index>
  </>;
}

export function AgentReportRows(props: {
  reports: AgentReport[];
  avatar: (run: string) => string | undefined;
  time: (timestamp: number) => import("solid-js").JSX.Element;
}) {
  return <div class="feed-reports">
    <Index each={props.reports}>{(report) => {
      const [expanded, setExpanded] = createSignal(false);
      const state = () => runStates[report().status];
      return <div class="feed-subagent feed-report" data-status={report().status}>
        <button class="feed-subagent-toggle" type="button" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
          <Icon name={state().icon!} class="feed-subagent-status" role="img" aria-label={state().label} />
          <span class="feed-agent-avatar" aria-hidden="true"><AgentAvatarFill agentId={report().agentId} avatar={props.avatar(report().run)} /></span>
          <span class="feed-subagent-summary">
            <b>{report().name}</b>
            {report().status === "done" ? " reported back" : report().status === "failed" ? " failed" : " was stopped"}
            <Show when={report().status === "done" ? firstLine(report().text) : report().status === "failed" ? report().error : undefined}>
              {(line) => <> · {line()}</>}
            </Show>
          </span>
          {props.time(report().endedAt)}
          <Icon name="chevron-right" class="feed-subagent-chevron" aria-hidden="true" />
        </button>
        <Show when={expanded()}>
          <div class="feed-subagent-details">
            <div class="feed-subagent-body">
              <Show when={report().status === "done"}>
                <AssistantText class="feed-subagent-markdown markdown-content" text={report().text} />
              </Show>
              <Show when={report().status === "failed" && report().error}><p class="feed-subagent-error">{report().error}</p></Show>
              <Show when={report().status === "stopped" && report().stoppedBy}><p>Stopped by {report().stoppedBy}</p></Show>
            </div>
          </div>
        </Show>
      </div>;
    }}</Index>
  </div>;
}

const namesList = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export function AgentsWorkingLine(props: { working: WorkingAgent[]; agentName?: string; onOpen?: (trigger: HTMLElement) => void }) {
  const count = () => props.working.length;
  const agent = () => props.agentName || "the agent";
  const line = () => <>
    <span class="agents-working-avatars" aria-hidden="true">
      <For each={props.working.slice(0, 3)}>{(working) =>
        <span class="feed-agent-avatar"><AgentAvatarFill agentId={working.agentId} avatar={working.avatar} /></span>
      }</For>
    </span>
    <span class="agents-working-text agents-working-long">
      <b>{namesList(props.working.map((working) => working.name))}</b> {count() === 1 ? "is" : "are"} working for {agent()}
    </span>
    <span class="agents-working-text agents-working-short">
      <b>{count() === 1 ? props.working[0]!.name : `${count()} agents`}</b> working for {agent()}
    </span>
  </>;
  return <Show when={count()}>
    <Show when={props.onOpen} fallback={<div class="agents-working">{line()}</div>}>
      <button type="button" class="agents-working agents-working-open" onClick={(event) => props.onOpen?.(event.currentTarget)}>
        {line()}
        <span class="agents-working-action">
          <span class="agents-working-long">Agent Conversations</span><span class="agents-working-short">View</span>
          <Icon name="chevron-right" size={14} aria-hidden="true" />
        </span>
      </button>
    </Show>
  </Show>;
}

/** Takes the place of the working line while a request to ask an agent here waits. "Review" goes to its card. */
export function AskReviewLine(props: { ask: DeviceAskDetails; avatar?: string; onReview: () => void }) {
  return <button type="button" class="agents-working ask-review" onClick={props.onReview}>
    <span class="agents-working-avatars" aria-hidden="true">
      <span class="feed-agent-avatar"><AgentAvatarFill agentId={props.ask.asking.id} avatar={props.avatar} /></span>
    </span>
    <span class="agents-working-text"><b>{escapeHidden(props.ask.asking.name)}</b> needs your OK to ask {escapeHidden(props.ask.asked.name)}</span>{" "}
    <span class="ask-review-go">Review<Icon name="chevron-right" aria-hidden="true" /></span>
  </button>;
}
