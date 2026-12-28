import { createEffect, createMemo, createSignal, For, Index, onMount, Show, type JSX } from "solid-js";
import { createLiveClock } from "../../lib/live-clock";
import { useViewerImage } from "../../lib/requester";
import { A } from "@solidjs/router";
import type { AgentRun, AgentRunDetail as Detail } from "@mage/shared/types";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { RoomPersonAvatar } from "../rooms/RoomAgentAvatar";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { RemoteAgentMark } from "../RemoteAgentMark";
import { roomRunParts } from "../rooms/room-run-activity";
import { agentGatewayName } from "../rooms/MentionPill";
import "../rooms/MentionPill.css";
import { agentRunIsLive, agentRunNeedsOk, agentRunOffline, AgentRunStatus, agentRunRow } from "./agent-run-status";
import { agentRunMoment, agentRunSince } from "./agent-run-time";
import { AgentFiles } from "./AgentFiles";
import { SourceAvatar, SourceLink, sourceKindLabel } from "./background-run";
import { AssistantText } from "./ChatBlocks";
import { TraceView, type TraceDisclosures } from "./TraceView";
import type { AnswerPart } from "./FeedTranscript";
import "./AgentConversations.css";

type Addition = NonNullable<Detail["additions"]>[number];

/** The open steps of the parts of a run that follow an addition, by the open steps of its first part. */
const laterDisclosures = new WeakMap<TraceDisclosures, TraceDisclosures[]>();

function disclosuresFor(disclosures: TraceDisclosures, segment: number): TraceDisclosures {
  if (!segment) return disclosures;
  const later = laterDisclosures.get(disclosures) ?? [];
  laterDisclosures.set(disclosures, later);
  return later[segment - 1] ??= new Map();
}

/** A part without a time of its own has the time of the part before it, or of its turn. */
function partTime(part: AnswerPart): number | undefined {
  if (part.type === "tool") return part.call.startedAt;
  return part.type === "thinking" ? part.startedAt : part.timestamp;
}

function AdditionBlock(props: { addition: Addition; by: string; note?: string }) {
  return <div class="agent-run-request">
    <span>Added by {props.by} · {agentRunMoment(props.addition.readAt ?? props.addition.sentAt)}{props.note ? ` · ${props.note}` : ""}</span>
    <p>{props.addition.text}</p>
  </div>;
}

/** One agent run, live or finished. It knows nothing of a chat: the run and every action come from outside. */
export function AgentRunDetail(props: {
  run: { name: string; agentId: string; avatar?: string; origin?: AgentRun["origin"] };
  detail?: Detail;
  /** "unavailable" when the run does not exist or the user lost access. */
  problem?: "error" | "unavailable";
  disclosures: TraceDisclosures;
  mode: "simple" | "full";
  /** Without it, there is no Back button. */
  backLabel?: string;
  /** `false` leaves the focus where it is. */
  takeFocus?: boolean;
  /** Below the hop line: a request that waits for the user. */
  card?: JSX.Element;
  /** The page of the conversation of this run. */
  openHref?: string;
  footer?: JSX.Element;
  /** The row that gets the focus. Back gets it without one. */
  focusRunId?: string;
  scrollTop?: number;
  onScroll?: (top: number) => void;
  onBack: () => void;
  onClose: () => void;
  onRetry: () => void;
  onOpenRun: (run: AgentRun) => void;
  /** Without it, there is no Stop button. It rejects when the run cannot stop. */
  onStop?: () => Promise<void>;
}) {
  let back: HTMLButtonElement | undefined;
  let close!: HTMLButtonElement;
  const head = () => back ?? close;
  let body!: HTMLDivElement;
  const [stopping, setStopping] = createSignal(false);
  const [stopFailed, setStopFailed] = createSignal(false);
  const live = () => !!props.detail && agentRunIsLive(props.detail);
  const now = createLiveClock(live);
  let restored = false;
  createEffect(() => {
    if (restored || !props.detail) return;
    restored = true;
    queueMicrotask(() => {
      body.scrollTop = props.scrollTop ?? 0;
      if (props.focusRunId) agentRunRow(body, props.focusRunId)?.focus({ preventScroll: true });
    });
  });
  onMount(() => { if (props.takeFocus !== false) head().focus({ preventScroll: true }); });
  // The gateway could not read the chat of the first agent.
  const unread = () => props.detail?.id === "first" && props.detail.status === "done" && props.detail.endedAt === undefined && !props.detail.reply;

  const rounds = createMemo(() => {
    const detail = props.detail;
    if (!detail) return [];
    const { items, live: round } = detail.steps;
    const turns = (round && agentRunIsLive(detail) ? [...items, round] : items)
      .map((turn) => ({ id: "id" in turn ? turn.id : undefined, at: "timestamp" in turn ? turn.timestamp : undefined,
        parts: roomRunParts([turn]) }));
    // Without steps (an unread chat of the first agent, or steps that are not here), the runs below show as the calls that asked for them.
    // A run in a room keeps the "Asking" steps of rooms.
    if ((detail.stepsMissing && detail.origin.kind !== "room") || (detail.id === "first" && !turns.some((turn) => turn.parts.length))) {
      // A run that came over a link has no call ID.
      return [{ id: undefined, at: undefined, parts: (detail.children ?? []).map((child) => ({ type: "tool" as const, call: {
        id: child.toolCallId || child.id, name: "ask_agent",
        arguments: { action: "start", agent: child.agentId, message: child.task }, status: "done" as const, isError: false } })) }];
    }
    return turns;
  });
  // The reply block shows the final text of a done run, so the steps leave it out. A turn without a message can
  // come after that text.
  const replyPart = () => {
    if (props.detail?.status !== "done") return;
    const all = rounds().flatMap((turn) => turn.parts);
    const last = all.at(-1);
    return last?.type === "text" ? last : [...all].reverse().find((part) => part.type === "text" && part.text === props.detail!.reply);
  };
  const steps = createMemo(() => {
    const reply = replyPart();
    return rounds().map(({ id, at, parts }) => ({ id, at, parts: parts.filter((part) => part !== reply) }));
  });
  // No tool call starts the run that a mention in a room starts, so each one gets its own "Asking" step, after
  // the turn that asked it.
  const roomChildren = () => props.detail?.origin.kind === "room" ? props.detail.children ?? [] : [];
  const asking = (child: NonNullable<Detail["children"]>[number]) => ({ type: "tool" as const, call: {
    id: child.id, name: "ask_agent", status: "done" as const, isError: false,
    arguments: { action: "start", agent: child.agentId, message: child.task },
  } });
  const roomOrigin = () => props.detail?.origin.kind === "room" ? props.detail.origin : undefined;
  const offlineGateway = () => roomOrigin() && props.detail?.offlineSince !== undefined && !rounds().some((turn) => turn.parts.length)
    ? props.detail.gateway ?? agentGatewayName(props.detail.agentId) : undefined;
  const parts = createMemo(() => {
    // Without the steps of the run, an "Asking" step has no place to show.
    if (offlineGateway()) return [];
    const placed = new Set(steps().map((turn) => turn.id));
    return [
      ...steps().flatMap((turn) => [...turn.parts, ...roomChildren().filter((child) => turn.id !== undefined && child.turnId === turn.id).map(asking)]),
      ...roomChildren().filter((child) => child.turnId === undefined || !placed.has(child.turnId)).map(asking),
    ];
  });
  /** The steps, cut where the agent got an addition. The last segment has no addition. */
  const segments = createMemo(() => {
    // Without the steps of the run, no addition has a place between them.
    const read = (props.detail?.stepsMissing ? [] : props.detail?.additions ?? []).filter((addition) => addition.readAt !== undefined)
      .sort((a, b) => a.readAt! - b.readAt!);
    if (!read.length) return [{ parts: parts(), addition: undefined as Addition | undefined }];
    const times = new Map<AnswerPart, number>();
    let time = 0;
    for (const turn of steps()) {
      time = turn.at ?? time;
      for (const part of turn.parts) times.set(part, time = partTime(part) ?? time);
    }
    const left = [...parts()];
    return [...read.map((addition) => {
      const end = left.findIndex((part) => (times.get(part) ?? Infinity) >= addition.readAt!);
      return { parts: left.splice(0, end < 0 ? left.length : end), addition: addition as Addition | undefined };
    }), { parts: left, addition: undefined }];
  });
  /** The additions after the steps: the unread ones, or all of them, oldest first, when there are no steps. */
  const laterAdditions = () => {
    const all = props.detail?.additions ?? [];
    if (!props.detail?.stepsMissing) return all.filter((addition) => addition.readAt === undefined);
    return [...all].sort((a, b) => (a.readAt ?? a.sentAt) - (b.readAt ?? b.sentAt));
  };
  const children = createMemo(() => props.detail?.origin.kind === "room"
    ? roomChildren().map((child) => ({ ...child, toolCallId: child.id })) : props.detail?.children ?? []);
  const agentRuns = {
    byCall: createMemo(() => new Map(children().map((child) => [child.toolCallId || child.id, child]))),
    byId: createMemo(() => new Map(children().map((child) => [child.id, child]))),
    open: (child: AgentRun) => props.onOpenRun(child),
  };
  async function stop() {
    // A disabled or removed Stop button drops the focus, and Escape needs it in the run.
    head().focus({ preventScroll: true });
    setStopping(true);
    setStopFailed(false);
    try {
      await props.onStop!();
    } catch {
      setStopFailed(true);
    } finally {
      setStopping(false);
    }
  }
  const offlineNote = (detail: Detail) => {
    const gateway = detail.gateway!;
    const start = `${gateway} went offline ${agentRunSince(detail.offlineSince!)}. ${detail.name} may still be working there`;
    // The first agent has no caller on this computer that waits for a report.
    return detail.callerAgentId.endsWith(`@${gateway}`) || detail.id === "first"
      ? `${start}. The rest shows when it’s back.`
      : `${start}, and the report arrives when it’s back. After 1 hour, ${detail.callerName} goes on without it.`;
  };
  const userName = () => roomOrigin()?.user.name ?? props.detail?.user?.name;
  const viewerImage = useViewerImage();
  /**
   * The request of a room run is the message of the agent, which names the agent that it mentioned.
   * That name shows as a plain pill. A mention at the start is not in the text at all.
   */
  const task = () => {
    const detail = props.detail!;
    const at = roomOrigin()?.mentionAt;
    if (at === undefined || !detail.task.startsWith(detail.name, at)) return detail.task;
    return <>{detail.task.slice(0, at)}<span class="room-mention-tag">
      <span class="room-mention-at">@</span>{detail.name}</span>{detail.task.slice(at + detail.name.length)}</>;
  };
  const firstName = () => userName()?.trim().split(/\s+/)[0];

  return <section class="panel-surface agent-run" data-background={props.detail?.origin.source || props.run.origin?.source ? "" : undefined} aria-label={`${props.run.name}’s run`} onKeyDown={(event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    props.onBack();
  }}>
    <header class="panel-surface-header agent-run-head">
      <Show when={props.backLabel}>
        <button ref={back} type="button" class="chat-toolbar-button" aria-label={props.backLabel} onClick={() => props.onBack()}>
          <Icon name="arrow-left" aria-hidden="true" />
        </button>
      </Show>
      <Show when={props.detail}>{(detail) => <>
        <span class="agent-run-avatar" aria-hidden="true"><AgentAvatarFill agentId={detail().agentId} avatar={detail().avatar} /></span>
        <h2>{detail().name}</h2>
        <Show when={!agentRunOffline(detail())}><RemoteAgentMark gateway={detail().gateway} /></Show>
        <AgentRunStatus run={detail()} now={now()} named />
      </>}</Show>
      <span class="agent-run-actions">
        <Show when={live() && props.onStop}>
          <Button size="sm" icon="square" class="agent-run-stop" disabled={stopping()} onClick={() => void stop()}>
            {stopping() ? "Stopping…" : "Stop"}
          </Button>
        </Show>
        <button ref={close} type="button" class="chat-toolbar-button" aria-label="Close panel" onClick={() => props.onClose()}>
          <Icon name="x" aria-hidden="true" />
        </button>
      </span>
    </header>
    <Show when={stopFailed()}><p role="alert" class="agent-run-alert">Couldn’t stop this run. Try again.</p></Show>
    <div ref={body} class="panel-surface-body agent-run-body" onScroll={() => { if (props.detail) props.onScroll?.(body.scrollTop); }}>
      <Show when={props.problem !== "unavailable"} fallback={<div role="alert">
        <p>This run isn’t available.</p>
        <p class="agent-conversations-note">It doesn’t exist, or you can’t use this agent any more.</p>
      </div>}>
        <Show when={props.detail} fallback={
          <Show when={props.problem} fallback={<p class="agent-conversations-note" role="status">Loading…</p>}>
            <p class="agent-conversations-note" role="alert">Couldn’t load this run. <Button size="sm" variant="ghost" onClick={() => { head().focus({ preventScroll: true }); props.onRetry(); }}>Retry</Button></p>
          </Show>
        }>{(detail) => <>
          <div class="agent-run-request">
            <span>Asked by {detail().id === "first" && detail().origin.source
              ? `a ${sourceKindLabel(detail().origin.source!).toLowerCase()}` : detail().callerName} · {agentRunMoment(detail().startedAt)}</span>
            <p>{task()}</p>
            <AgentFiles files={detail().files} form="button" />
          </div>
          <Show when={detail().path}>{(path) =>
            <ol class="agent-run-path" aria-label="Path">
              <li><Show when={detail().origin.source} fallback={<>
                <RoomPersonAvatar name={userName() ?? "You"} image={roomOrigin()?.user.image ?? viewerImage(userName())} size={16} class="agent-run-path-avatar" />{firstName() ?? "You"}
              </>}>{(source) => <>
                <SourceAvatar source={source()} />
                <SourceLink agentId={detail().origin.agentId} source={source()} text={sourceKindLabel(source())} />
              </>}</Show></li>
              <For each={path()}>{(step) => <li>
                <Icon name="chevron-right" size={12} aria-hidden="true" />
                <span class="agent-run-path-avatar" aria-hidden="true"><AgentAvatarFill agentId={step.agentId} avatar={step.avatar} /></span>
                <span>{step.name}</span>
              </li>}</For>
            </ol>
          }</Show>
          <Show when={detail().hopLimit}>{(limit) => <p class="agent-run-hop">Hop {detail().hop} of {limit()} with {detail().callerName}{detail().hop === limit() ? " · last hop" : ""}</p>}</Show>
          <Show when={props.openHref}>{(href) => <A class="agent-conversations-open agent-run-open" href={href()}>
            <Icon name="bot-message-square" size={14} aria-hidden="true" />Open conversation
          </A>}</Show>
          <Show when={agentRunOffline(detail()) && !roomOrigin()}>
            <div class="agent-run-offline"><Icon name="wifi-off" size={16} aria-hidden="true" /><p>{offlineNote(detail())}</p></div>
          </Show>
          {props.card}
          <Index each={segments()}>{(segment, index) => {
            const last = () => index === segments().length - 1;
            return <>
              <TraceView parts={segment().parts} working={last() && detail().status === "working"}
                stopped={last() && detail().status === "stopped"} failed={last() && detail().status === "failed"}
                timestamp={detail().startedAt} pendingLabel={last() ? detail().steps.live?.activity : undefined}
                disclosures={disclosuresFor(props.disclosures, index)} mode={detail().fullView === false ? "simple" : props.mode}
                narrationClass="agent-run-reply markdown-content" openAtFirst agentRuns={agentRuns}
                needsOk={last() && agentRunNeedsOk(detail())}
                waitingFor={last() && detail().status === "waiting" ? detail().waitingFor?.map((waited) => waited.name) : undefined}
                runTimes />
              <Show when={segment().addition}>{(addition) => <AdditionBlock addition={addition()} by={detail().callerName} />}</Show>
            </>;
          }}</Index>
          <For each={laterAdditions()}>{(addition) =>
            <AdditionBlock addition={addition} by={detail().callerName}
              note={addition.error ? `Not delivered: ${addition.error}` : addition.readAt !== undefined ? undefined : !live() ? "Not read"
                : addition.waitsForOk ? "Waiting for your OK" : "Not read yet"} />}</For>
          <Show when={unread()}>
            <p class="agent-conversations-note">The steps and the reply of {detail().name} aren’t available here.</p>
          </Show>
          <Show when={offlineGateway()}>{(gateway) =>
            <p class="agent-conversations-note">The steps aren’t available while {gateway()} is offline.</p>}</Show>
          <Show when={!unread() && detail().stepsMissing}>
            <p class="agent-conversations-note">The steps of {detail().name} aren’t available here.</p>
          </Show>
          <Show when={!unread() && !detail().stepsMissing && !offlineGateway() && detail().status === "done" && !parts().some((part) => part.type === "tool")}>
            <p class="agent-conversations-note">Replied without using a tool.</p>
          </Show>
          <Show when={!unread() && detail().status === "done"}>
            <div class="agent-run-outcome"><h3>Reply</h3>
              <AssistantText class="agent-run-reply markdown-content" text={detail().reply ?? ""} options={{ copyCode: true }} />
              <AgentFiles files={detail().replyFiles} form="button" />
            </div>
          </Show>
          <Show when={detail().status === "failed"}>
            <div class="agent-run-outcome"><h3>Error</h3><p class="agent-run-error">{detail().error}</p>
              <AgentFiles files={detail().replyFiles} form="button" />
            </div>
          </Show>
          <Show when={detail().status === "stopped"}>
            <div class="agent-run-outcome"><h3>Stopped</h3>
              <p class="agent-conversations-note">{detail().stoppedBy ? `Stopped by ${detail().stoppedBy}` : "This run was stopped."}</p>
            </div>
          </Show>
        </>}</Show>
      </Show>
    </div>
    <Show when={props.detail && props.footer}><footer class="agent-run-foot">{props.footer}</footer></Show>
  </section>;
}
