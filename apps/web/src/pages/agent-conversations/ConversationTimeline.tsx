import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useViewerImage } from "../../lib/requester";
import { formatElapsedTimer } from "@mage/shared/activity-summary";
import type { AgentConversationDetail, AgentConversationRow, AgentConversationTimelineBar } from "@mage/shared/types";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { SourceAvatar, sourceKindLabel } from "../../components/chat/background-run";
import { agentRunIsLive, agentRunOffline, agentRunStates, agentRunStatusText } from "../../components/chat/agent-run-status";
import { agentRunClock } from "../../components/chat/agent-run-time";
import { RoomPersonAvatar } from "../../components/rooms/RoomAgentAvatar";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { Tooltip } from "../../components/ui/Tooltip";
import { conversationReported, firstName, outlineRows } from "./conversation-outline";
import {
  barBox, personWords, placeBarWords, quietCenter, timelineArrows, timelineScale, timelineTicks,
  PERSON_LANE, RUN_LANE, type TimelineScale,
} from "./conversation-timeline-layout";
import "./ConversationTimeline.css";

/** The offline icon before the words of its bar, and the space after it. */
const ICON_ROOM = 17;

const listNames = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The words of a bar, the full text first, then its short form. */
function barWords(bar: AgentConversationTimelineBar, row: AgentConversationRow): string[] {
  if (bar.kind === "unknown") return [];
  if (bar.kind === "offline") return [`${row.gateway} ${bar.endedAt === undefined ? "is" : "was"} offline`];
  if (bar.kind === "work") return bar.label ? [bar.label] : [];
  const names = listNames([...new Set(bar.runs?.map((run) => run.name))]);
  if (!names) return [bar.endedAt === undefined && row.needsOk ? "Waiting for your OK" : "Waiting"];
  if (bar.beforeStart) return [`Waiting to ask ${names}`];
  const short = `Waiting for ${names}`;
  return bar.chatFree ? [`${short}. The turn is over, so the chat is free.`, short] : [short];
}

/** Widths of one line of text in the font of the page. Without a canvas, an estimate from the length. */
function textMeasure(element: () => HTMLElement | undefined) {
  const context = document.createElement("canvas").getContext("2d");
  return (text: string, weight = 500) => {
    const node = element();
    if (!context || !node) return text.length * 6.5;
    context.font = `${weight} 12px ${getComputedStyle(node).fontFamily}`;
    return Math.ceil(context.measureText(text).width);
  };
}

export function ConversationTimeline(props: {
  conversation: AgentConversationDetail;
  rows: Map<string, AgentConversationRow>;
  childIds: Map<string, string[]>;
  /** Clock of the gateway. */
  now: number;
  selected?: string;
  onSelect: (id: string) => void;
  failed: boolean;
  onRetry: () => void;
}) {
  let root!: HTMLDivElement;
  let track!: HTMLSpanElement;
  const [width, setWidth] = createSignal(0);
  const [fonts, setFonts] = createSignal(0);
  const measureText = textMeasure(() => root);
  const measure = (text: string, weight?: number) => { fonts(); return measureText(text, weight); };
  onMount(() => {
    const resize = () => setWidth(track.clientWidth);
    const observer = new ResizeObserver(resize);
    observer.observe(track);
    window.addEventListener("resize", resize);
    resize();
    void document.fonts?.ready.then(() => setFonts(1));
    onCleanup(() => { observer.disconnect(); window.removeEventListener("resize", resize); });
  });

  const data = () => props.conversation;
  const timeline = () => data().timeline;
  const live = () => data().endedAt === undefined;
  const end = () => data().endedAt ?? (props.now || Date.now());
  const scale = createMemo(() => timelineScale({ startedAt: data().startedAt, end: end(), live: live(), width: width() || 1 }));
  const ticks = createMemo(() => timelineTicks(scale()));

  return <div ref={root} class="timeline">
    <div class="timeline-axis" aria-hidden="true">
      <span />
      <span ref={track} class="timeline-ticks">
        <Show when={timeline()} fallback={<Show when={!props.failed}><em>Loading…</em></Show>}>
          <For each={ticks().map((tick) => tick.offset)}>{(offset) => {
            const tick = () => ticks().find((item) => item.offset === offset);
            return <span style={{ left: `${tick()?.x}px` }} data-zero={offset ? undefined : ""}>{tick()?.text}</span>;
          }}</For>
          <Show when={live()}><b style={{ left: `${scale().x(end())}px` }}>now</b></Show>
        </Show>
      </span>
    </div>
    <Show when={timeline()} fallback={
      <Show when={props.failed}>
        <p class="agent-conversations-page-note" role="alert">
          Couldn’t load the timeline. <Button size="sm" onClick={props.onRetry}>Retry</Button>
        </p>
      </Show>
    }>
      <Lanes {...props} scale={scale()} ticks={ticks()} measure={measure} />
    </Show>
  </div>;
}

function Lanes(props: Parameters<typeof ConversationTimeline>[0] & {
  scale: TimelineScale;
  ticks: ReturnType<typeof timelineTicks>;
  measure: (text: string, weight?: number) => number;
}) {
  const data = () => props.conversation;
  const timeline = () => data().timeline!;
  const viewerImage = useViewerImage();
  const live = () => data().endedAt === undefined;
  const end = () => props.scale.end;
  const reported = createMemo(() => conversationReported(data()));
  const source = () => data().origin.source;
  const linked = () => !!data().origin.gateway;
  const barsOf = (id: string) => timeline().bars[id] ?? [];
  /** A room keeps the answers, so its page claims no report. */
  const room = () => data().origin.room;
  /** The member who started a room conversation. Absent when it is the viewer. */
  const member = () => room() && !data().origin.user?.viewer ? data().origin.user : undefined;

  const events = createMemo(() => {
    const list = [{ key: "ask", time: data().startedAt, fin: false,
      text: source() ? `starts at ${agentRunClock(data().startedAt)}` : `asks ${data().first.name}` }];
    if (reported()) list.push({ key: "result", time: data().endedAt!, fin: true, text: "gets the result" });
    for (const aside of timeline().asides ?? []) {
      const took = aside.endedAt === undefined ? undefined : aside.endedAt - aside.startedAt;
      const answered = took === undefined ? "" : `, answered in ${took < 60_000 ? `${Math.round(took / 1000)} s`
        : `${Math.floor(took / 60_000)} min ${Math.round(took % 60_000 / 1000)} s`}`;
      list.push({ key: `aside:${aside.startedAt}`, time: aside.startedAt, fin: false, text: `asks something else${answered}` });
    }
    const places = personWords(list.map((event) => ({ x: props.scale.x(event.time), width: props.measure(event.text) })), props.scale.width);
    return list.map((event, index) => ({ ...event, ...places[index]! }));
  });
  // An ended room conversation has no report: its answers are in the room.
  const quiet = () => linked() || (room() && !live()) ? undefined : reported() ? "Nothing reached you until the report"
    : live() ? "Nothing from the agents reaches you while it runs" : "Nothing reached you";
  const quietAt = () => quiet() === undefined ? undefined : quietCenter([
    props.scale.x(data().startedAt), props.scale.x(end()),
    ...(timeline().asides ?? []).flatMap((aside) => [props.scale.x(aside.startedAt), props.scale.x(aside.endedAt ?? aside.startedAt)]),
  ], props.measure(quiet()!, 400));
  const personName = () => source() ? sourceKindLabel(source()!) : member() ? firstName(member()!.name) : "You";
  const personText = () => {
    const asked = source() ? `A ${source()!.kind === "job" ? "schedule" : "webhook"} started ${data().first.name}.`
      : `${personName()} asked ${data().first.name}.`;
    if (live() || linked() || room()) return asked;
    if (!reported()) return `${asked} No result reached you.`;
    return `${asked} The result came after ${formatElapsedTimer(data().endedAt! - data().startedAt)}.`;
  };

  const arrows = createMemo(() => timelineArrows({
    rows: outlineRows(data()).map(({ row }) => ({ id: row.id, startedAt: row.startedAt, endedAt: row.endedAt, status: row.status,
      parent: row.id === "first" ? undefined : row.parentRunId && props.rows.has(row.parentRunId) ? row.parentRunId : "first" })),
    startedAt: data().startedAt, endedAt: data().endedAt, asides: timeline().asides ?? [], report: reported(),
  }));

  function Lane(lane: { id: string; depth: number }) {
    const row = () => props.rows.get(lane.id)!;
    const level = () => Math.min(lane.depth, 4);
    const starts = () => barsOf(lane.id).map((bar) => bar.startedAt);
    const endGlyph = () => !agentRunIsLive(row()) && row().endedAt !== undefined ? agentRunStates[row().status].icon : undefined;
    const label = () => {
      // A chat that cannot be read gives no end time: the end of its bar stands in.
      const endedAt = row().endedAt ?? (agentRunIsLive(row()) ? undefined : barsOf(lane.id).at(-1)?.endedAt);
      const status = agentRunStatusText({ ...row(), endedAt }, end());
      const running = row().status === "working" && !row().needsOk;
      const duration = formatElapsedTimer((endedAt ?? end()) - row().startedAt);
      // An offline gateway gives no live state and no timer.
      if (agentRunOffline(row())) return `${row().name}, ${row().gateway} is offline`;
      return [row().name, running ? "Working" : status, ...(row().status === "done" ? [] : [duration])].join(", ");
    };
    const description = () => barsOf(lane.id).flatMap((bar) => {
      const words = barWords(bar, row())[0];
      return words ? [`${words}${bar.kind === "offline" ? " for" : ","} ${formatElapsedTimer((bar.endedAt ?? end()) - bar.startedAt)}.`] : [];
    }).join(" ");
    let name!: HTMLElement;
    return <li>
      <button type="button" class="timeline-lane" data-row={lane.id} style={{ "--indent": `${level() * 18}px` }}
        aria-label={label()} aria-describedby={`timeline-words-${lane.id}`}
        aria-current={props.selected === lane.id ? "true" : undefined} onClick={() => props.onSelect(lane.id)}>
        <span class="timeline-name">
          <For each={Array.from({ length: level() }, (_, index) => index)}>{(index) =>
            <i class="timeline-guide" style={{ left: `${index * 18 + 19}px` }} />}</For>
          <span class="agent-conversations-page-avatar timeline-avatar" aria-hidden="true">
            <AgentAvatarFill agentId={row().agentId} avatar={row().avatar} />
          </span>
          <Tooltip label={row().name} disabled={() => name.scrollWidth <= name.clientWidth}><b ref={name}>{row().name}</b></Tooltip>
        </span>
        <span class="timeline-track" aria-hidden="true">
          <For each={starts()}>{(startedAt) => {
            const bar = () => barsOf(lane.id).find((item) => item.startedAt === startedAt)!;
            const box = () => barBox(props.scale, startedAt, bar().endedAt ?? end());
            const last = () => starts().at(-1) === startedAt;
            const words = () => barWords(bar(), row());
            const offline = () => bar().kind === "offline";
            const place = () => placeBarWords({ box: box(), words: words().map((text) => ({ text, width: props.measure(text) + (offline() ? ICON_ROOM : 0) })),
              last: last(), glyph: !!endGlyph(), trackWidth: props.scale.width });
            const shown = () => { const value = place(); return value.place === "hidden" ? undefined : value; };
            const title = () => bar().kind === "unknown" ? "Not recorded" : words()[0];
            const span = () => `${agentRunClock(startedAt)} to ${agentRunClock(bar().endedAt ?? end())} · ${formatElapsedTimer((bar().endedAt ?? end()) - startedAt)}`;
            return <Tooltip label={title() ?? span()} detail={title() ? span() : undefined}>
              <span class="timeline-bar" data-kind={bar().kind} data-now={!offline() && bar().endedAt === undefined && agentRunIsLive(row()) ? "" : undefined}
                data-words={shown()?.place} style={{ left: `${box().left}px`, width: `${box().width}px` }}>
                <Show when={shown()}>{(value) => <span class="timeline-words" classList={{ "timeline-past-glyph": !!endGlyph() }}>
                  <Show when={offline()}><Icon name="wifi-off" size={13} aria-hidden="true" /></Show>{value().text}
                </span>}</Show>
              </span>
            </Tooltip>;
          }}</For>
          <Show when={lane.id === "first"}>
            <For each={(timeline().asides ?? []).map((aside) => aside.startedAt)}>{(startedAt) => {
              const aside = () => timeline().asides!.find((item) => item.startedAt === startedAt)!;
              const box = () => barBox(props.scale, startedAt, aside().endedAt ?? end());
              return <span class="timeline-aside" style={{ left: `${box().left}px`, width: `${box().width}px` }} />;
            }}</For>
          </Show>
          <Show when={endGlyph()}>{(icon) =>
            <span class="timeline-end" data-status={row().status} style={{ left: `${props.scale.x(row().endedAt!)}px` }}>
              <Icon name={icon()} size={14} aria-hidden="true" />
            </span>}</Show>
        </span>
      </button>
      <span class="timeline-description" id={`timeline-words-${lane.id}`} hidden>{description()}</span>
      <Show when={props.childIds.get(lane.id)?.length}>
        <ul role="list">
          <For each={props.childIds.get(lane.id)}>{(id) => <Lane id={id} depth={lane.depth + 1} />}</For>
        </ul>
      </Show>
    </li>;
  }

  return <div class="timeline-rows">
    <div class="timeline-grid" aria-hidden="true">
      <For each={props.ticks.map((tick) => tick.offset)}>{(offset) =>
        <i style={{ left: `${props.ticks.find((tick) => tick.offset === offset)?.x}px` }} />}</For>
      <Show when={live()}><i class="timeline-now" style={{ left: `${props.scale.x(end())}px` }} /></Show>
    </div>
    <div class="timeline-person" style={{ height: `${PERSON_LANE}px` }}>
      <span class="timeline-name" aria-hidden="true">
        <Show when={source()} fallback={<RoomPersonAvatar name={data().user?.name ?? "You"} image={data().origin.user?.image ?? viewerImage(data().user?.name)} size={22} />}>
          {(value) => <SourceAvatar source={value()} />}
        </Show>
        <b>{personName()}</b>
      </span>
      <span class="timeline-track" aria-hidden="true">
        <span class="timeline-line" style={{ left: `${props.scale.x(data().startedAt)}px`, width: `${props.scale.x(end()) - props.scale.x(data().startedAt)}px` }} />
        <Show when={quietAt()}>{(x) => <span class="timeline-quiet" style={{ left: `${x()}px` }}>{quiet()}</span>}</Show>
        <For each={events().map((event) => event.key)}>{(key) => {
          const event = () => events().find((item) => item.key === key)!;
          return <Tooltip label={event().text} detail={agentRunClock(event().time)}>
            <span class="timeline-dot" data-fin={event().fin ? "" : undefined} data-left={event().left ? "" : undefined}
              style={{ left: `${props.scale.x(event().time)}px` }}>
              <Show when={!event().hidden}><span>{event().text}</span></Show>
            </span>
          </Tooltip>;
        }}</For>
      </span>
      <p class="timeline-person-text">{personText()}</p>
    </div>
    <ul class="timeline-lanes" role="list" aria-label="Runs">
      <Lane id="first" depth={0} />
    </ul>
    <For each={arrows().map((arrow) => arrow.key)}>{(key) => {
      const arrow = () => arrows().find((item) => item.key === key)!;
      return <span class="timeline-arrow" aria-hidden="true" data-kind={arrow().kind} data-direction={arrow().direction}
        style={{ "--x": `${props.scale.x(arrow().at)}px`, top: `${arrow().top}px`, height: `${arrow().height}px` }}>
        <Show when={arrow().kind === "report"}><b style={{ top: `${RUN_LANE / 4}px` }}>{data().first.name} reports back</b></Show>
      </span>;
    }}</For>
  </div>;
}
