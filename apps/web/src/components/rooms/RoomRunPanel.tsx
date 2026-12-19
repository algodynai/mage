import { Icon } from "../ui/Icon";
import { batch, createEffect, createMemo, createSignal, Index, onCleanup, onMount, Show } from "solid-js";
import type { FeedDetail, FeedItem, FeedPart, FeedLive, FeedWindow } from "@mage/shared/types";
import { fetchRoomMessage, stopRoomRun, type RoomScope } from "../../api/rooms";
import type { RoomAgentProfile } from "../../lib/room-agents";
import { Tooltip } from "../ui/Tooltip";
import { useIsPhone } from "../../lib/viewport";
import { mentionStatusLine, RoomMessageContent, watchRoomRun, type RoomRunSelection } from "./MentionPill";
import { registerNova } from "../../lib/nova";
import { Button } from "../ui/Button";
import { RoomAgentAvatar } from "./RoomAgentAvatar";
import { Activity } from "../chat/Activity";
import { feedActivityRows, lastActivityFailed, markActive } from "../chat/FeedTranscript";
import { AssistantText } from "../chat/ChatBlocks";
import { roomRunParts } from "./room-run-activity";
import "./RoomRunPanel.css";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
type UserMessage = Extract<FeedItem, { role: "user" }>;
export type RoomRunDisclosures = Map<number, Map<string, boolean>>;
const waitingGroup = -1;

function RunNova() {
  let host!: HTMLSpanElement;
  return <span ref={host} class="room-run-nova" aria-hidden="true">
    <canvas ref={(element) => onCleanup(registerNova(element, host))} />
  </span>;
}

export function RoomRunPanel(props: {
  room: RoomScope;
  selection: RoomRunSelection;
  agent?: RoomAgentProfile;
  /** Other room agents, to show display names in the request's mentions. */
  agents?: RoomAgentProfile[];
  status: Pick<FeedWindow, "roomRuns" | "roomQueued">;
  viewerId?: string;
  owner: boolean;
  singleUser: boolean;
  onClose: () => void;
  onBack?: () => void;
  mode: "simple" | "full";
  disclosures?: RoomRunDisclosures;
  onOpenRun: (selection: RoomRunSelection) => void;
}) {
  const isPhone = useIsPhone();
  let close!: HTMLButtonElement;
  let back: HTMLButtonElement | undefined;
  onMount(() => { if (isPhone() || props.onBack) (back ?? close).focus({ preventScroll: true }); });
  const [error, setError] = createSignal("");
  const [retry, setRetry] = createSignal(0);
  const [ended, setEnded] = createSignal(false);
  const [stopped, setStopped] = createSignal(false);
  const [repliedAt, setRepliedAt] = createSignal<number>();
  const replied = () => repliedAt() !== undefined;
  const [request, setRequest] = createSignal<UserMessage>();
  const [now, setNow] = createSignal(Date.now());
  const [stopping, setStopping] = createSignal(false);
  const [stopError, setStopError] = createSignal("");
  const run = () => props.selection.runId === undefined ? undefined
    : props.status.roomRuns?.find(({ agentId, runId }) => agentId === props.selection.agentId && runId === props.selection.runId);
  // The feed's run list drops a run as soon as it settles, before the next poll sees it end.
  const working = () => props.selection.runId !== undefined && !ended() && !replied() && (!props.status.roomRuns || !!run());
  const canStop = () => working() && (props.owner || (!!props.viewerId && props.viewerId === run()?.startedBy.id));
  // The gateway reports no run start: use the request's time, or when this panel first saw the run.
  const openedAt = Date.now();
  const elapsed = () => now() - (request()?.timestamp ?? openedAt);
  const name = () => props.agent?.name ?? props.selection.name;
  createEffect(() => {
    if (!working()) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(tick));
  });
  createEffect(() => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    fetchRoomMessage(props.room, props.selection.messageId, controller.signal).then((item) => {
      if (!controller.signal.aborted && item.role === "user") setRequest((settled) => settled ?? item);
    }, () => {});
  });
  async function stop() {
    const runId = props.selection.runId;
    if (stopping() || !runId) return;
    setStopError("");
    setStopping(true);
    try {
      await stopRoomRun(props.room, props.selection.agentId, runId);
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 409) setStopError(error.message);
    } finally {
      setStopping(false);
    }
  }
  // Only rounds materialized by the endpoint survive the run. A live sample may contain held thinking.
  const [confirmedRounds, setConfirmedRounds] = createSignal<Pick<FeedDetail, "reasoning" | "toolCalls" | "parts">[]>([]);
  const [liveRound, setLiveRound] = createSignal<FeedLive>();
  const [answer, setAnswer] = createSignal("");
  const rounds = () => {
    const live = working() ? liveRound() : undefined;
    return live ? [...confirmedRounds(), live] : confirmedRounds();
  };
  const disclosures: RoomRunDisclosures = props.disclosures ?? new Map();
  function disclosureFor(group: number) {
    const saved = disclosures.get(group);
    if (saved) return saved;
    const created = new Map<string, boolean>();
    disclosures.set(group, created);
    return created;
  }
  const pendingLabel = () => working() ? liveRound()?.activity : undefined;
  const parts = createMemo(() => roomRunParts(rounds()));
  const rows = createMemo(() => {
    const mapped = feedActivityRows(parts(), {
      timestamp: request()?.timestamp ?? openedAt, pendingLabel: pendingLabel(), showApps: false,
    });
    const groups = mapped.filter((row) => row.type === "activity");
    const waiting = working() && !groups.some((group) => group.items.length);
    if (waiting && !groups.length) mapped.push({ type: "activity", items: [] });
    if (!waiting && groups.length) {
      // The waiting disclosure belongs to the live group, even after CLI narration arrives.
      const initial = disclosures.get(waitingGroup);
      if (initial) {
        disclosures.set(groups.length - 1, initial);
        disclosures.delete(waitingGroup);
      }
    }
    return { mapped, waiting };
  });
  const lastGroup = () => rows().mapped.findLastIndex((row) => row.type === "activity");

  function show(items: Pick<FeedDetail, "reasoning" | "toolCalls" | "parts">[], live: FeedLive | null) {
    batch(() => {
      setError("");
      setConfirmedRounds(items);
      setLiveRound(live ?? undefined);
    });
  }

  createEffect(() => {
    retry();
    const selection = props.selection;
    const controller = new AbortController();
    let settleRetry: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => { controller.abort(); clearTimeout(settleRetry); });
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const failed = () => setError("Could not load the run trace.");

    async function readReply(id: string) {
      try {
        const value = await fetchRoomMessage(props.room, id, signal());
        if (controller.signal.aborted) return;
        // The answer block shows the final reply, so the trace drops it as a step.
        const parts: FeedPart[] | undefined = value.parts?.at(-1)?.type === "text" ? value.parts.slice(0, -1) : value.parts;
        batch(() => {
          setEnded(false);
          setRepliedAt(value.timestamp);
          setAnswer(value.text);
          show([{ ...value, parts }], null);
        });
      } catch {
        if (!controller.signal.aborted) failed();
      }
    }

    if (selection.replyId !== undefined) {
      void readReply(selection.replyId);
      return;
    }

    async function readSettledRequest(tries: number) {
      try {
        const item = await fetchRoomMessage(props.room, selection.messageId, signal());
        if (controller.signal.aborted || item.role !== "user") return;
        setRequest(item);
        const mention = item.mentions?.find(({ agentId }) => agentId === selection.agentId);
        if (mention?.replyId) void readReply(mention.replyId);
        else if (tries > 1 && (mention?.state === "working" || mention?.state === "received")) {
          settleRetry = setTimeout(() => void readSettledRequest(tries - 1), 300);
        }
      } catch { /* The confirmed rounds remain visible. */ }
    }

    watchRoomRun(props.room, selection.agentId, selection.runId, {
      onTrace(trace) {
        setStopped(trace.stopped === true);
        show(trace.items, trace.live);
      },
      onEnd() {
        batch(() => {
          setEnded(true);
          setLiveRound(undefined);
          setError("");
        });
        // A selected request can outlive the room feed's tail.
        void readSettledRequest(3);
      },
      onError() { if (!confirmedRounds().length && !liveRound()) failed(); },
    });
  });

  return <div class="room-run">
    <header class="panel-surface-header room-run-head">
      <Show when={props.onBack}>
        <Tooltip label="Back to room">
          <button ref={back} type="button" class="chat-toolbar-button room-panel-icon-btn" aria-label="Back to room" onClick={() => props.onBack?.()}>
            <Icon name="arrow-left" aria-hidden="true" />
          </button>
        </Tooltip>
      </Show>
      <Show when={props.agent}>{(agent) => <RoomAgentAvatar agent={agent()} size={24} />}</Show>
      <h2>{name()}</h2>
      <span class="room-run-status" role="status">
        <Show when={working()}><RunNova /></Show>
        <Show when={replied()}><Icon name="check" size={14} aria-hidden="true" /></Show>
        {working() ? mentionStatusLine("working", { elapsed: elapsed() })
          : replied() ? mentionStatusLine("replied", { repliedAt: repliedAt() }) : ended() ? "Ended" : ""}
      </span>
      <Show when={canStop()}>
        <Button size="sm" icon="square" classList={{ "room-run-stop": true }} disabled={stopping()} onClick={() => void stop()}>Stop</Button>
      </Show>
      <button ref={close} type="button" class="chat-toolbar-button room-panel-icon-btn" aria-label="Close run panel" onClick={props.onClose}>
        <Icon name="x" aria-hidden="true" />
      </button>
    </header>
    <div class="room-run-body">
      <Show when={request()}>{(item) =>
        <div class="room-run-ask">
          <span class="room-run-by">Asked by {item().sender} · {clock.format(item().timestamp)}</span>
          <RoomMessageContent room={props.room} item={item()} agents={props.agents ?? (props.agent ? [props.agent] : [])}
            status={props.status} viewerId={props.viewerId} owner={props.owner} onOpenRun={props.onOpenRun} />
        </div>
      }</Show>
      <Show when={stopError()}><p role="alert" class="room-error">{stopError()}</p></Show>
      <Show when={ended() && !replied()}><p class="room-ended-trace" role="status">Run ended.</p></Show>
      <Show when={error()} fallback={<>
        <Index each={rows().mapped}>{(row, index) => {
          const group = () => { const current = row(); return current.type === "activity" ? current : undefined; };
          const narration = () => { const current = row(); return current.type === "text" ? current.text : undefined; };
          const running = () => working() && index === lastGroup();
          const groupPosition = () => rows().mapped.slice(0, index).filter((entry) => entry.type === "activity").length;
          return <>
            <Show when={group()}>{(activity) =>
              <Show when={disclosureFor(rows().waiting ? waitingGroup : groupPosition())} keyed>{(disclosure) =>
                <Activity steps={markActive(activity().items, running())} running={running()}
                  stopped={stopped() && index === lastGroup()}
                  failedWithoutReply={ended() && !replied() && index === lastGroup() && lastActivityFailed(parts())}
                  liveGlyph={RunNova} defaultOpen={running()} mode={props.mode} pendingLabel={running() ? pendingLabel() : undefined}
                  disclosures={disclosure} />
              }</Show>
            }</Show>
            <Show when={narration()}>{(text) => <AssistantText class="room-run-reply markdown-content" text={text()} />}</Show>
          </>;
        }}</Index>
        <Show when={answer()}>{(text) =>
          <AssistantText class="room-run-reply markdown-content" text={text()} options={{ copyCode: true }} />
        }</Show>
      </>}>
        <p role="alert" class="room-error">{error()} <Button size="sm" variant="ghost" onClick={() => { setError(""); setRetry((value) => value + 1); }}>Retry</Button></p>
      </Show>
    </div>
    <Show when={!props.singleUser}><footer class="room-run-foot"><Icon name="users" size={14} aria-hidden="true" />Everyone in this room can see this run.</footer></Show>
  </div>;
}
