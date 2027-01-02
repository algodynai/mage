import { Icon } from "../ui/Icon";
import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show, untrack } from "solid-js";
import { insert } from "solid-js/web";
import { agentRoomMentionTokens } from "@mage/shared/agent-room-mentions";
import { roomMentionId, roomMentionTokens } from "@mage/shared/room-mentions";
import type { FeedItem, FeedWindow, RoomMention, RoomRunStatus, RoomRunTrace } from "@mage/shared/types";
import { cancelRoomMention, fetchRoomFeed, fetchRoomMessage, fetchRoomRun, stopRoomAgentRun, stopRoomRun, type RoomScope } from "../../api/rooms";
import { registerNova } from "../../lib/nova";
import type { RoomAgentProfile } from "../../lib/room-agents";
import { renderMarkdownCached } from "../../lib/markdown";
import { renderUserMarkdown } from "../chat/ChatBlocks";
import { MessageBody, type Drawing } from "../chat/MessageBody";
import { RoomAgentAvatar } from "./RoomAgentAvatar";
import { activityLiveLabel } from "@mage/shared/activity-summary";
import { createLiveClock } from "../../lib/live-clock";
import { feedActivityRows, markActive } from "../chat/FeedTranscript";
import { toolLabelTemplates } from "../../lib/tool-labels";
import { roomRunParts } from "./room-run-activity";
import "./MentionPill.css";

export type RoomRunSelection = { agentId: string; name: string; messageId: string } & (
  | { runId: string; replyId?: undefined; agentRunId?: undefined }
  | { replyId: string; runId?: undefined; agentRunId?: undefined }
  /** A run that an agent started: it opens as an agent run. */
  | { agentRunId: string; runId?: undefined; replyId?: undefined }
);

/** A turn of a room run, which the room run panel shows. */
export type RoomTurnSelection = Extract<RoomRunSelection, { agentRunId?: undefined }>;

export function watchRoomRun(room: RoomScope, agentId: string, runId: string, callbacks: {
  onTrace: (trace: RoomRunTrace) => void;
  onEnd?: () => void;
  onError?: () => void;
}) {
  const lifetime = new AbortController();
  let pending = false;
  function end() {
    clearInterval(interval);
    callbacks.onEnd?.();
  }
  const refresh = async () => {
    if (pending) return;
    pending = true;
    try {
      const trace = await fetchRoomRun(room, agentId, runId, AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]));
      if (lifetime.signal.aborted) return;
      if (trace.runId !== runId) return end();
      callbacks.onTrace(trace);
      if (trace.stopped) end();
    } catch (reason) {
      if (lifetime.signal.aborted) return;
      if (typeof reason === "object" && reason !== null && "status" in reason && reason.status === 404) end();
      else callbacks.onError?.();
    } finally { pending = false; }
  };
  const interval = setInterval(() => void refresh(), 3_000);
  onCleanup(() => { lifetime.abort(); clearInterval(interval); });
  void refresh();
}

const statusLabel = { received: "Received", working: "Working", waiting: "Waiting", replied: "Replied", ended: "Ended",
  offline: "Offline", refused: "Not started" };

/** What the pill shows. The state of a live run wins over the state of the mention. */
function pillState(mention: RoomMention): keyof typeof statusLabel {
  if (mention.notStarted) return mention.notStarted.reason === "offline" ? "offline" : "refused";
  if (mention.live) return mention.live.offline ? "offline" : mention.live.status;
  return mention.state;
}

/** The computer of a borrowed agent, from the suffix of its ID: the hostname before the first dot. */
export const agentGatewayName = (agentId: string) => agentId.slice(agentId.lastIndexOf("@") + 1).split(".")[0];
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The line under the agent's name: "Working · 0:48", "Replied · 3:05 PM", "Received · waiting to start". */
export function mentionStatusLine(state: RoomMention["state"], detail: { elapsed?: number; repliedAt?: number } = {}) {
  if (state === "working") return detail.elapsed === undefined ? "Working" : `Working · ${formatElapsed(detail.elapsed)}`;
  if (state === "replied") return detail.repliedAt === undefined ? "Replied" : `Replied · ${clock.format(detail.repliedAt)}`;
  return state === "received" ? "Received · waiting to start" : "Ended";
}

function MentionPill(props: {
  room: RoomScope;
  token: string;
  name: string;
  agent?: RoomAgentProfile;
  mention: RoomMention;
  messageId: string;
  /** Timestamp of the request message. */
  requestedAt: number;
  run?: RoomRunStatus;
  canStop: boolean;
  canCancel: boolean;
  preferAbove?: boolean;
  onOpenRun: (selection: RoomRunSelection) => void;
}) {
  let pill!: HTMLButtonElement;
  let group!: HTMLSpanElement;
  let card: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  let pointerIsTouch = false;
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [step, setStep] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [repliedAt, setRepliedAt] = createSignal<number>();
  const state = () => pillState(props.mention);
  const live = () => props.mention.live;
  const runId = () => live() ? props.mention.agentRunId ?? live()!.runId ?? props.run?.runId : props.run?.runId;
  const startedBy = () => live()?.startedBy ?? props.run?.startedBy;
  const running = () => state() === "working" || state() === "waiting";
  const statusLine = () => {
    const mention = props.mention;
    if (mention.notStarted) return mention.notStarted.text;
    if (state() === "offline") return `${agentGatewayName(mention.agentId)} is offline. ${props.name} may still be working there.`;
    if (state() === "waiting") {
      const names = live()?.waitingFor?.map((waited) => waited.name).join(", ");
      return names ? `Waiting for ${names}` : "Waiting";
    }
    return mentionStatusLine(state() === "working" ? "working" : mention.state, { elapsed: elapsed(), repliedAt: repliedAt() });
  };
  const opens = () => !!(live() ? props.mention.agentRunId || props.mention.replyId || runId()
    : props.mention.agentRunId ?? (state() === "working" ? runId() : state() === "replied" ? props.mention.replyId
      : state() === "ended" && !props.mention.notStarted ? props.mention.runId : undefined));

  function show() {
    clearTimeout(timer);
    if (!closing) setOpen(true);
  }

  function hide() {
    clearTimeout(timer);
    setOpen(false);
  }

  function scheduleClose() {
    clearTimeout(timer);
    timer = setTimeout(hide, 150);
  }

  function positionCard() {
    if (!card || !open()) return;
    const rect = pill.getBoundingClientRect();
    const margin = 16;
    const gap = 6;
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - card.offsetWidth - margin));
    const aboveSpace = rect.top - gap;
    const belowSpace = window.innerHeight - rect.bottom - gap;
    const above = props.preferAbove
      ? aboveSpace >= card.offsetHeight || belowSpace < card.offsetHeight && aboveSpace >= belowSpace
      : belowSpace < card.offsetHeight && aboveSpace > belowSpace;
    card.style.left = `${left}px`;
    card.style.top = `${above ? aboveSpace - card.offsetHeight : rect.bottom + gap}px`;
    card.classList.toggle("room-mention-card-above", above);
  }

  createEffect(positionCard);

  createEffect(() => {
    if (!open()) return;
    const reposition = () => positionCard();
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !group.contains(event.target)) hide();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reposition);
    if (card) observer?.observe(card);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      observer?.disconnect();
    });
  });
  createEffect(() => {
    const currentRun = runId();
    setStep("");
    // An agent run has its own detail route, so the card shows no step for it.
    if (!open() || state() !== "working" || !currentRun || props.mention.agentRunId) return;
    watchRoomRun(props.room, props.mention.agentId, currentRun, {
      onTrace(trace) {
        const pending = trace.live?.activity;
        const rounds = trace.live ? [...trace.items, trace.live] : trace.items;
        const rows = feedActivityRows(roomRunParts(rounds), { timestamp: props.requestedAt, pendingLabel: pending, showApps: false });
        const group = rows.findLast((row) => row.type === "activity");
        setStep(group ? activityLiveLabel(markActive(group.items, true), pending, { templates: toolLabelTemplates() }) : "");
      },
    });
  });
  // The gateway reports no run start. A run started by this request began at the request's
  // timestamp; a joined request counts from when this client first saw the run working.
  let seenWorking: number | undefined;
  createEffect(() => { if (state() === "working") seenWorking ??= Date.now(); });
  const now = createLiveClock(() => open() && state() === "working");
  const elapsed = () => now() - (props.run?.messageId === props.messageId ? props.requestedAt : seenWorking ?? now());
  createEffect(() => {
    const reply = props.mention.replyId;
    if (!open() || state() !== "replied" || !reply) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    fetchRoomMessage(props.room, reply, controller.signal)
      .then((item) => { if (!controller.signal.aborted) setRepliedAt(item.timestamp); }, () => {});
  });
  onCleanup(() => clearTimeout(timer));

  async function endRequest() {
    if (busy()) return;
    const currentRun = runId();
    const working = running() || (state() === "offline" && !!live());
    if (working ? !props.canStop || !currentRun : state() !== "received" || !props.canCancel) return;
    setError("");
    setBusy(true);
    try {
      if (working && props.mention.agentRunId) await stopRoomAgentRun(props.room, props.mention.agentRunId);
      else if (working && currentRun) await stopRoomRun(props.room, props.mention.agentId, currentRun);
      else await cancelRoomMention(props.room, props.messageId, props.mention.agentId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not end the request.");
    } finally { setBusy(false); }
  }

  function openRun() {
    const base = { agentId: props.mention.agentId, name: props.name, messageId: props.messageId };
    const active = runId();
    const reply = props.mention.replyId;
    const agentRunId = props.mention.agentRunId;
    if (agentRunId) props.onOpenRun({ ...base, agentRunId });
    else if (live()) {
      // A waiting run has no live turn: show the turn that answered this mention.
      if (state() === "waiting" && reply) props.onOpenRun({ ...base, replyId: reply });
      else if (active) props.onOpenRun({ ...base, runId: active });
    } else if (state() === "working" && active) props.onOpenRun({ ...base, runId: active });
    else if (state() === "replied" && reply) props.onOpenRun({ ...base, replyId: reply });
    else if (state() === "ended" && props.mention.runId) props.onOpenRun({ ...base, runId: props.mention.runId });
    hide();
  }

  function enter(event: PointerEvent) {
    if (event.pointerType !== "touch") show();
  }

  function leave(event: PointerEvent) {
    if (event.pointerType !== "touch" && !card?.contains(document.activeElement)) scheduleClose();
  }

  return <span ref={group} class="room-mention" onFocusOut={(event) => {
      if (!(event.relatedTarget instanceof Node) || !group.contains(event.relatedTarget)) scheduleClose();
    }} onKeyDown={(event) => {
      if (event.key !== "Escape" || !open()) return;
      event.stopPropagation();
      event.preventDefault();
      closing = true;
      hide();
      pill.focus();
      closing = false;
    }}>
    <button ref={pill} type="button" class="room-mention-pill" data-state={state()}
      aria-label={`${props.token}, ${statusLabel[state()]}`} aria-expanded={open()} aria-controls={open() ? id : undefined}
      onPointerEnter={enter} onPointerLeave={leave}
      onPointerDown={(event) => { pointerIsTouch = event.pointerType === "touch"; }}
      onFocus={() => { if (!pointerIsTouch) show(); }}
      onClick={() => { if (pointerIsTouch && open()) hide(); else show(); }}>
      <span class="room-mention-at" aria-hidden="true">@</span>{props.name}
      <Show when={state() === "working"}>
        <canvas class="room-mention-nova" role="img" aria-label="Nova"
          ref={(element) => onCleanup(registerNova(element, pill))} />
      </Show>
      <Show when={state() === "replied"}>
        <Icon class="room-mention-check" name="check" role="img" aria-label="Replied" />
      </Show>
      <Show when={state() === "waiting"}><Icon class="room-mention-glyph" name="hourglass" aria-hidden="true" /></Show>
      <Show when={state() === "offline"}><Icon class="room-mention-glyph" name="wifi-off" aria-hidden="true" /></Show>
      <Show when={state() === "refused"}><Icon class="room-mention-glyph" name="circle-slash" aria-hidden="true" /></Show>
    </button>
    <Show when={open()}>
      <span class="room-mention-card" ref={(element) => { card = element; queueMicrotask(positionCard); }}
        id={id} role="group" aria-label={props.name + " request"} onPointerEnter={enter} onPointerLeave={leave}>
        <span class="room-mention-card-head">
          <Show when={props.agent}>{(agent) => <RoomAgentAvatar agent={agent()} size={28} />}</Show>
          <span><strong>{props.name}</strong>
            <span class="room-mention-status">{statusLine()}</span></span>
        </span>
        <Show when={state() === "working" && step()}>
          <span class="room-mention-step">{step()}</span>
        </Show>
        <span class="room-mention-card-actions">
          <Show when={opens()}>
            <button type="button" class="room-mention-btn primary" onClick={openRun}>
              <Icon name="maximize-2" aria-hidden="true" />Open run
            </button>
          </Show>
          <Show when={state() === "received" && props.canCancel}>
            <button type="button" class="room-mention-btn" disabled={busy()} onClick={() => void endRequest()}>Cancel request</button>
          </Show>
          <Show when={(running() || (state() === "offline" && live())) && runId()}>
            <Show when={props.canStop}>
              <button type="button" class="room-mention-btn stop" disabled={busy()} onClick={() => void endRequest()}>
                <span class="room-mention-stop-square" aria-hidden="true" />Stop
              </button>
            </Show>
          </Show>
          <Show when={running() && startedBy() && !props.canStop}>
            <span class="room-mention-lock"><Icon name="lock" aria-hidden="true" />Only {startedBy()?.name} can stop it</span>
          </Show>
        </span>
        <Show when={error()}><span role="alert" class="room-mention-error">{error()}</span></Show>
      </span>
    </Show>
  </span>;
}

type Message = Extract<FeedItem, { role: "user" | "assistant" }>;

export function RoomMessageContent(props: {
  room: RoomScope;
  item: Message;
  text?: string;
  agents: RoomAgentProfile[];
  status: Pick<FeedWindow, "roomRuns" | "roomQueued">;
  viewerId?: string;
  owner: boolean;
  preferAbove?: boolean;
  onOpenRun: (selection: RoomRunSelection) => void;
  /** How the blocks of an agent message draw: `false` keeps them as text. Without it, their controls are off. */
  drawing?: Drawing | false;
}) {
  const [refreshed, setRefreshed] = createSignal<{ source: Message; message: Message; verified: Map<string, string> }>();
  const currentRefresh = () => {
    const current = refreshed();
    return current?.source === props.item ? current : undefined;
  };
  const message = () => currentRefresh()?.message ?? props.item;
  const mentions = createMemo(() => new Map(message().mentions?.map((mention) => [mention.agentId, mention])));
  const activeRuns = createMemo(() => new Map(props.status.roomRuns?.map((run) => [run.agentId, run])));
  const runIds = createMemo<Map<string, string>>((prior) => {
    const next = new Map<string, string>();
    for (const [agentId, mention] of mentions()) {
      if (mention.state !== "working" || mention.live) continue;
      const active = activeRuns().get(agentId);
      // A joined request can be working on a run started by a different message.
      // Keep that association until the mention changes state. A later run for
      // the same agent is unrelated to an older row outside the live tail.
      const starterRun = active?.messageId === props.item.id ? active?.runId : undefined;
      const runId = prior.get(agentId) ?? currentRefresh()?.verified.get(agentId) ?? starterRun;
      if (runId) next.set(agentId, runId);
    }
    return next;
  }, new Map());
  const runFor = (id: string) => {
    const run = activeRuns().get(id);
    return run?.runId === runIds().get(id) ? run : undefined;
  };
  const stale = createMemo(() => [...mentions().values()].filter((mention) =>
    (mention.state === "working" && !mention.live && props.status.roomRuns && !runFor(mention.agentId)) ||
    (mention.state === "received" && props.status.roomQueued &&
      !props.status.roomQueued.some(({ messageId, agentId }) => messageId === props.item.id && agentId === mention.agentId)),
  ).map(({ agentId, state }) => [agentId, state, activeRuns().get(agentId)?.runId].join(":")).join(","));
  createEffect(() => {
    const source = props.item;
    if (!stale()) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => { controller.abort(); clearTimeout(retry); });
    const candidates = untrack(() => [...mentions().values()].flatMap(({ agentId, state }) => {
      const active = activeRuns().get(agentId);
      const starterIsEarlier = active && Number(active.messageId.slice(2)) < Number(source.id.slice(2));
      return state === "working" && starterIsEarlier && !runIds().get(agentId) ? [active] : [];
    }));
    async function reconcile(tries: number) {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      try {
        // A joined request must still be Working in the same read as its candidate
        // run. History pages may have been produced before the socket's latest run.
        const page = candidates.length ? await fetchRoomFeed(props.room, { around: source.id }, 1, signal) : undefined;
        const item = page ? page.items.find(({ id }) => id === source.id) : await fetchRoomMessage(props.room, source.id, signal);
        if (controller.signal.aborted || (item?.role !== "user" && item?.role !== "assistant")) return;
        const verified = new Map(candidates.flatMap(({ agentId, runId }) =>
          item.mentions?.some((mention) => mention.agentId === agentId && mention.state === "working") &&
          page?.roomRuns?.some((run) => run.agentId === agentId && run.runId === runId) &&
          activeRuns().get(agentId)?.runId === runId ? [[agentId, runId] as const] : [],
        ));
        const before = mentions();
        const changed = item.mentions?.some((mention) => {
          const previous = before.get(mention.agentId);
          return previous?.state !== mention.state || previous.replyId !== mention.replyId;
        });
        if (changed || verified.size) setRefreshed({ source, message: item, verified });
        else if (tries > 1) retry = setTimeout(() => void reconcile(tries - 1), 300);
      } catch { /* A later authoritative frame can still update the mention. */ }
    }
    void reconcile(3);
  });
  const agentOf = (id: string) => props.agents.find((agent) => agent.id === id);
  const text = createMemo(() => props.text ?? props.item.text);
  const agentIds = createMemo(() => [...mentions().keys()], undefined, {
    equals: (previous, next) => previous.length === next.length && previous.every((id, index) => id === next[index]),
  });
  const pill = (agentId: string, literal: string) => {
    const run = () => runFor(agentId);
    const mention = () => {
      const current = mentions().get(agentId)!;
      return !current.live && current.state === "working" && runIds().get(agentId) && !run()
        ? { ...current, state: "ended" as const } : current;
    };
    const mount = document.createElement("span");
    const name = agentOf(agentId)?.name ?? roomMentionId(agentId);
    insert(mount, <MentionPill room={props.room} token={props.item.role === "assistant" ? "@" + name : literal}
      agent={agentOf(agentId)} name={name}
      requestedAt={props.item.timestamp} mention={mention()} messageId={props.item.id} run={run()}
      canStop={props.owner || (!!props.viewerId && props.viewerId === (mention().live?.startedBy.id ?? run()?.startedBy.id))}
      canCancel={props.owner || (!!props.viewerId && (props.viewerId === mention().cancelBy ||
        (props.item.role === "user" && props.viewerId === props.item.senderId)))}
      preferAbove={props.preferAbove}
      onOpenRun={props.onOpenRun} />);
    return mount;
  };

  // Stands for a mention while the Markdown renders. A message cannot guess it, also not with HTML entities.
  const mark = "\uE000" + Math.random().toString(36).slice(2);
  /** An agent message with a mark at each mention that gets a pill. The shared parser says which tokens count. */
  const agentText = createMemo(on([text, agentIds], ([source, ids]) => {
    const tokens: { agentId: string; literal: string }[] = [];
    const seen = new Set<string>();
    let marked = "";
    let end = 0;
    for (const { agentId, index } of agentRoomMentionTokens(source, ids)) {
      if (seen.has(agentId)) continue;
      seen.add(agentId);
      marked += source.slice(end, index) + `${mark}-${tokens.length}\uE001`;
      end = index + roomMentionId(agentId).length + 1;
      tokens.push({ agentId, literal: source.slice(index, end) });
    }
    return { marked: marked + source.slice(end), tokens };
  }));

  /** One text part between two blocks of an agent message, with its pills. */
  function AgentTextPart(part: { text: string }) {
    const content = createMemo(() => {
      const markdown = document.createElement("div");
      markdown.className = "markdown-content";
      markdown.innerHTML = renderMarkdownCached(part.text, { copyCode: true });
      const walker = document.createTreeWalker(markdown, NodeFilter.SHOW_TEXT);
      const marks: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node as Text).data.includes(mark)) marks.push(node as Text);
      }
      const { tokens } = untrack(agentText);
      for (const node of marks) {
        const pieces = node.data.split(new RegExp(mark + "-(\\d+)\uE001"));
        node.replaceWith(...pieces.map((piece, index) => index % 2
          ? untrack(() => pill(tokens[Number(piece)].agentId, tokens[Number(piece)].literal)) : piece));
      }
      return markdown;
    });
    return <>{content()}</>;
  }

  /** The Markdown of a message of a person, with its pills. */
  function PersonMessage() {
    const body = createMemo(on([text, agentIds], ([source, ids]) => {
      const markdown = document.createElement("div");
      markdown.className = "markdown-content";
      markdown.innerHTML = renderUserMarkdown(source);
      const remaining = new Set(ids);
      if (!remaining.size) return markdown;

      // Collect the original text nodes before inserting any live pill content.
      const walker = document.createTreeWalker(markdown, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => node.parentElement?.closest("code, pre, a")
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      const textNodes: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text);
      for (const node of textNodes) {
        if (!remaining.size) break;
        const replacement = document.createDocumentFragment();
        let end = 0;
        for (const { agentId, index } of roomMentionTokens(node.data, ids)) {
          if (!remaining.delete(agentId)) continue;
          const literal = node.data.slice(index, index + roomMentionId(agentId).length + 1);
          replacement.append(node.data.slice(end, index), pill(agentId, literal));
          end = index + literal.length;
        }
        if (!end) continue;
        replacement.append(node.data.slice(end));
        node.replaceWith(replacement);
      }
      for (const agentId of remaining) {
        const line = document.createElement("p");
        line.append(pill(agentId, "@" + roomMentionId(agentId)));
        markdown.append(line);
      }
      return markdown;
    }));
    return <>{body()}</>;
  }

  return <Show when={props.item.role === "assistant"} fallback={<PersonMessage />}>
    <MessageBody class="markdown-content" text={agentText().marked} drawing={props.drawing === false ? undefined : props.drawing ?? { live: false }}
      renderText={(part) => <AgentTextPart text={part()} />} />
  </Show>;
}
