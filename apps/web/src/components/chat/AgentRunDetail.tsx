import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { AgentRun, AgentRunDetail as Detail } from "@mage/shared/types";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { RoomPersonAvatar } from "../rooms/RoomAgentAvatar";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { roomRunParts } from "../rooms/room-run-activity";
import { agentRunIsLive, agentRunNeedsOk, AgentRunStatus, agentRunRow } from "./agent-run-status";
import { agentRunMoment } from "./agent-run-time";
import { AgentFiles } from "./AgentFiles";
import { SourceAvatar, SourceLink, sourceKindLabel } from "./background-run";
import { AssistantText } from "./ChatBlocks";
import { TraceView, type TraceDisclosures } from "./TraceView";
import "./AgentConversations.css";

/** One agent run, live or finished. It knows nothing of a chat: the run and every action come from outside. */
export function AgentRunDetail(props: {
  run: { name: string; agentId: string; avatar?: string; origin?: AgentRun["origin"] };
  detail?: Detail;
  /** "unavailable" when the run does not exist or the user lost access. */
  problem?: "error" | "unavailable";
  disclosures: TraceDisclosures;
  mode: "simple" | "full";
  backLabel: string;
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
  let back!: HTMLButtonElement;
  let body!: HTMLDivElement;
  const [now, setNow] = createSignal(Date.now());
  const [stopping, setStopping] = createSignal(false);
  const [stopFailed, setStopFailed] = createSignal(false);
  const live = () => !!props.detail && agentRunIsLive(props.detail);
  createEffect(() => {
    if (!live()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  let restored = false;
  createEffect(() => {
    if (restored || !props.detail) return;
    restored = true;
    queueMicrotask(() => {
      body.scrollTop = props.scrollTop ?? 0;
      if (props.focusRunId) agentRunRow(body, props.focusRunId)?.focus({ preventScroll: true });
    });
  });
  onMount(() => back.focus({ preventScroll: true }));

  const parts = createMemo(() => {
    const detail = props.detail;
    if (!detail) return [];
    const { items, live: round } = detail.steps;
    const all = roomRunParts(round && agentRunIsLive(detail) ? [...items, round] : items);
    // The reply block shows the final text of a done run, so the steps leave it out.
    return detail.status === "done" && all.at(-1)?.type === "text" ? all.slice(0, -1) : all;
  });
  const children = createMemo(() => props.detail?.children ?? []);
  const agentRuns = {
    byCall: createMemo(() => new Map(children().map((child) => [child.toolCallId, child]))),
    byId: createMemo(() => new Map(children().map((child) => [child.id, child]))),
    open: (child: AgentRun) => props.onOpenRun(child),
  };
  async function stop() {
    // A disabled or removed Stop button drops the focus, and Escape needs it in the run.
    back.focus({ preventScroll: true });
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
  const userName = () => props.detail?.user?.name;
  const firstName = () => userName()?.trim().split(/\s+/)[0];

  return <section class="panel-surface agent-run" data-background={props.detail?.origin.source || props.run.origin?.source ? "" : undefined} aria-label={`${props.run.name}’s run`} onKeyDown={(event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    props.onBack();
  }}>
    <header class="panel-surface-header agent-run-head">
      <button ref={back} type="button" class="chat-toolbar-button" aria-label={props.backLabel} onClick={() => props.onBack()}>
        <Icon name="arrow-left" aria-hidden="true" />
      </button>
      <Show when={props.detail}>{(detail) => <>
        <span class="agent-run-avatar" aria-hidden="true"><AgentAvatarFill agentId={detail().agentId} avatar={detail().avatar} /></span>
        <h2>{detail().name}</h2>
        <AgentRunStatus run={detail()} now={now()} named />
      </>}</Show>
      <span class="agent-run-actions">
        <Show when={live() && props.onStop}>
          <Button size="sm" icon="square" class="agent-run-stop" disabled={stopping()} onClick={() => void stop()}>
            {stopping() ? "Stopping…" : "Stop"}
          </Button>
        </Show>
        <button type="button" class="chat-toolbar-button" aria-label="Close panel" onClick={() => props.onClose()}>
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
            <p class="agent-conversations-note" role="alert">Couldn’t load this run. <Button size="sm" variant="ghost" onClick={() => { back.focus({ preventScroll: true }); props.onRetry(); }}>Retry</Button></p>
          </Show>
        }>{(detail) => <>
          <div class="agent-run-request">
            <span>Asked by {detail().callerName} · {agentRunMoment(detail().startedAt)}</span>
            <p>{detail().task}</p>
            <AgentFiles files={detail().files} form="button" />
          </div>
          <Show when={detail().path}>{(path) =>
            <ol class="agent-run-path" aria-label="Path">
              <li><Show when={detail().origin.source} fallback={<>
                <RoomPersonAvatar name={userName() ?? "You"} size={16} class="agent-run-path-avatar" />{firstName() ?? "You"}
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
          <TraceView parts={parts()} working={detail().status === "working"} stopped={detail().status === "stopped"}
            failed={detail().status === "failed"} timestamp={detail().startedAt} pendingLabel={detail().steps.live?.activity}
            disclosures={props.disclosures} mode={props.mode} narrationClass="agent-run-reply markdown-content" openAtFirst
            agentRuns={agentRuns} needsOk={agentRunNeedsOk(detail())} waitingFor={detail().status === "waiting" ? detail().waitingFor?.map((waited) => waited.name) : undefined}
            runTimes />
          <Show when={detail().status === "done" && !parts().some((part) => part.type === "tool")}>
            <p class="agent-conversations-note">Replied without using a tool.</p>
          </Show>
          <Show when={detail().status === "done"}>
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
