import { channelSurface, SurfaceLogo } from "./SurfaceLogo";
import { ProjectSendRows } from "./ProjectSendRows";
import { AgentMessage } from "./AgentMessage";
import { AgentReportRows, AskedRows, handedOffRuns } from "./AgentHandoff";
import { Icon, type IconName } from "../ui/Icon";
import type { Drawing } from "./MessageBody";
import type { Answering } from "./drawn-block/open-state";
import { LoginFailureRow, type ProvidersLink } from "./LoginFailureRow";
import { UserImageThumbnails, createUserImages, type UserAttachmentUrl } from "./UserImageThumbnails";
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { A } from "@solidjs/router";
import { isNoReply } from "@mage/shared/no-reply";
import type { FeedDetail, Answered, ChatAnswer, FeedItem, FeedLive, FeedPart, FeedToolCall, InTurnMode, TurnPlan } from "@mage/shared/types";
import type { FullToolResultMessage, HistoryViewMode } from "../../api/types";
import { writeReplyClipboard } from "../../lib/clipboard";
import { formatAgentReply, formatReplyClipboard } from "../../lib/reply-clipboard";
import { CopyButton, createCopyFeedback } from "../CopyButton";
import { AssistantText, McpAppToolRow, UserText } from "./ChatBlocks";
import type { MentionAgent } from "./mention-tags";
import { Activity, ActivityPlaceholder, type ActivityStep, type AgentRunMaps } from "./Activity";
import { ThreadWorking } from "./ThreadWorking";
import { activityCallState } from "@mage/shared/activity-summary";
import type { AppViewCall, AppViews } from "./appViews";
import type { createFeedWindow } from "./feed-window";
import { subagentGist } from "./subagent-gist";
import { SubagentDispatchRow, showsDispatchRow, subagentDispatchArgs, subagentStatuses } from "./SubagentDispatchRow";
import { subagentElapsed, type ChatSubagents } from "./chat-subagents";
import type { SubagentRun } from "@mage/shared/types";
import "./styles/durable-feed.css";

type Assistant = Extract<FeedItem, { role: "assistant" }>;

export function createFeedDetails(loadDetail: (id: string, signal: AbortSignal) => Promise<FeedDetail>, beforeChange: () => void) {
  type Cached = { text: string; count: number; hasTrace?: true; activity?: string; detail?: FeedDetail; loaded?: true; controller: AbortController };
  const cache = new Map<string, Cached>();
  const [revision, setRevision] = createSignal(0);
  onCleanup(() => cache.forEach(({ controller }) => controller.abort()));

  const matches = (entry: Cached | undefined, item: Assistant) =>
    entry?.text === item.text && entry.count === item.toolCallCount && entry.hasTrace === item.hasTrace;

  return {
    get(item: FeedItem, freshness?: "settled") {
      if (item.role !== "assistant" || (!item.toolCallCount && !item.hasTrace)) return undefined;
      revision();
      const entry = cache.get(item.id);
      if (freshness === "settled" && (!entry?.loaded || entry.activity || !matches(entry, item))) return undefined;
      return entry?.detail;
    },
    load(item: FeedItem, activity?: string) {
      if (item.role !== "assistant" || (!item.toolCallCount && !item.hasTrace)) return;
      const previous = cache.get(item.id);
      const matching = matches(previous, item);
      if (matching && previous?.activity === activity) return;
      previous?.controller.abort();
      cache.delete(item.id);
      const oldest = cache.size >= 200 ? cache.keys().next().value : undefined;
      if (oldest) {
        cache.get(oldest)?.controller.abort();
        cache.delete(oldest);
      }
      const detail = previous?.detail;
      const controller = new AbortController();
      const entry = { text: item.text, count: item.toolCallCount, hasTrace: item.hasTrace, activity, controller, detail };
      cache.set(item.id, entry);
      void loadDetail(item.id, controller.signal).then((detail) => {
        if (controller.signal.aborted) return;
        beforeChange();
        cache.set(item.id, { ...entry, detail, loaded: true });
        setRevision((value) => value + 1);
      }, () => {
        if (controller.signal.aborted) return;
        if (previous?.detail) cache.set(item.id, previous);
        else cache.delete(item.id);
      });
    },
  };
}

function toolResult(call: FeedToolCall, timestamp: number): FullToolResultMessage | undefined {
  const view = call.result?.view ?? call.view;
  if (!call.result && !view) return undefined;
  return {
    role: "toolResult",
    toolCallId: call.id,
    parentToolCallId: call.parentToolCallId,
    toolName: call.name,
    content: call.result?.text ? [{ type: "text", text: call.result.text }] : [],
    isError: call.isError,
    details: call.result?.diff ? { diff: call.result.diff } : undefined,
    view,
    timestamp,
  };
}

export function feedAppViewCalls(
  feed: ReturnType<typeof createFeedWindow>,
  details: ReturnType<typeof createFeedDetails>,
): AppViewCall[] {
  const forCalls = (calls: FeedToolCall[], timestamp: number, history: boolean) =>
    calls.flatMap((call) => {
      const result = toolResult(call, timestamp);
      return result?.view ? [{ id: call.id, timestamp, view: call.view, result, text: call.result?.text, history }] : [];
    });
  const live = feed.detached() ? null : feed.live();
  return [
    ...feed.items().flatMap((item) => forCalls(details.get(item)?.toolCalls ?? [], item.timestamp, true)),
    ...forCalls(live?.toolCalls ?? [], Date.now(), false),
  ];
}

type TranscriptProps = {
  agentId: string;
  gateway?: string;
  gatewayPending?: boolean;
  /** Only the agent chat, of an agent on this gateway: a failed login then leads to Settings > Providers. */
  providersLink?: ProvidersLink;
  sessionId?: string;
  mode: HistoryViewMode;
  appViews: AppViews;
  agentName?: string;
  /** Agents that a user message can mention. */
  mentionAgents?: readonly MentionAgent[];
  subagents?: ChatSubagents;
  /** Call subagents workers, as the page of an item does. */
  workers?: boolean;
  /** The direct look with a named sender above each reply. */
  head?: ReplyHead;
  agentRuns?: AgentRunMaps;
  /** Show the message that a reply answers. */
  onShowRequest?: (messageId: string) => void;
  flashingSubagent?: string;
  subagentModelName?: (run: SubagentRun) => string | undefined;
  onUserMessage: (viewKey: string, text: string) => Promise<void>;
  /** Room feeds: a sender head (avatar, name, time) above each message instead of the chat footer. */
  userAvatar?: (item: Extract<FeedItem, { role: "user" }>) => JSX.Element;
  showAssistantSender?: boolean;
};
/** Who wrote a reply of an agent chat: a face and a name above its text. */
type ReplyHead = { name: string; avatar: () => JSX.Element };
type ToolRow = { id: string; name: string; arguments?: unknown; result?: FullToolResultMessage };
type TraceEntry = Extract<ActivityStep, { type: "thinking" }> | { type: "tool"; call: FeedToolCall };
type ActivityContext = { disclosures: Map<string, boolean>; stopped?: true; pendingLabel?: string; failedWithoutReply?: boolean };

type ThinkingPart = Extract<FeedPart, { type: "thinking" }>;

function sameThought(first: ThinkingPart, second: ThinkingPart) {
  return first.startedAt !== undefined && second.startedAt !== undefined
    ? first.startedAt === second.startedAt
    : first.thinking === second.thinking;
}

function thinkingStep(part: ThinkingPart): Extract<ActivityStep, { type: "thinking" }> {
  return { type: "thinking", content: part.thinking, startedAt: part.startedAt, endedAt: part.endedAt };
}

function feedToolStep(call: FeedToolCall): Extract<ActivityStep, { type: "tool" }> {
  return { ...call, type: "tool" };
}

function feedToolRow(call: FeedToolCall, timestamp: number): ToolRow {
  return { id: call.id, name: call.name, arguments: call.arguments, result: toolResult(call, call.endedAt ?? timestamp) };
}

export function markActive(items: ActivityStep[], running: boolean): ActivityStep[] {
  const last = items.at(-1);
  return running && last?.type === "thinking" && last.endedAt === undefined
    ? [...items.slice(0, -1), { ...last, active: true }] : items;
}

function ReplyHeadRow(props: { head: ReplyHead }) {
  return <div class="feed-reply-head">
    <span class="feed-reply-face" aria-hidden="true">{props.head.avatar()}</span>
    <strong>{props.head.name}</strong>
  </div>;
}

function hasWorkerRows(chat: ChatSubagents | undefined, items: ActivityStep[]) {
  return !!chat && items.some((item) => item.type === "tool" && !!item.id &&
    showsDispatchRow(chat, { id: item.id, name: item.name, arguments: item.arguments, status: item.status ?? "done" }));
}

function FeedAppRow(props: TranscriptProps & { row: ToolRow }) {
  return <McpAppToolRow agentId={props.agentId} gateway={props.gateway} gatewayPending={props.gatewayPending}
    sessionId={props.sessionId} appViews={props.appViews} onUserMessage={props.onUserMessage}
    toolCallId={props.row.id} name={props.row.name} arguments={props.row.arguments} result={props.row.result} />;
}

function mergeToolCall(stored: FeedToolCall, live: FeedToolCall): FeedToolCall {
  const state = live.status === "running" && stored.status !== "running" ? stored : live;
  return {
    ...stored, ...live, status: state.status, isError: state.isError,
    result: live.result ?? stored.result, view: live.view ?? stored.view,
    label: live.label ?? stored.label, progress: state.progress,
    startedAt: live.startedAt ?? stored.startedAt, endedAt: live.endedAt ?? stored.endedAt,
  };
}

function FeedDispatchRows(props: TranscriptProps & { items: ActivityStep[] }) {
  const calls = createMemo(() => new Map(props.items.flatMap((item) =>
    item.type === "tool" && item.id && subagentDispatchArgs(item)
      ? [[item.id, {
        id: item.id, name: item.name, arguments: item.arguments,
        status: item.status ?? "done", isError: item.isError ?? item.result?.isError ?? false,
      } satisfies FeedToolCall] as const] : []
  )));
  return <>
    <ProjectSendRows items={props.items} gateway={props.gateway} openable={!props.userAvatar && !props.showAssistantSender} time={(timestamp) => <FeedTime timestamp={timestamp} />} />
    <Show when={props.subagents} keyed>{(chat) =>
      <div class="subagent-dispatch-list">
        <For each={[...calls().keys()]}>{(id) =>
          <SubagentDispatchRow chat={chat} call={calls().get(id)!} agentName={props.agentName}
            flashing={props.flashingSubagent} modelName={props.subagentModelName} workers={props.workers} />
        }</For>
      </div>
    }</Show>
  </>;
}

function FeedActivity(props: TranscriptProps & ActivityContext & {
  detail?: FeedDetail;
  settled?: FeedDetail;
  live?: FeedLive;
  running?: boolean;
  timestamp: number;
  waiting: boolean;
}) {
  const running = createMemo(() => props.running ?? !!props.live);
  // The live projection contains only one round. Keep earlier entries in place until
  // detail catches up, and update the overlapping call without losing its result.
  const entries = createMemo<TraceEntry[]>((previous) => {
    const settled = props.settled;
    if (settled?.parts?.length) return settled.parts.flatMap((part): TraceEntry[] =>
      part.type === "text" ? [] : [part.type === "thinking" ? thinkingStep(part) : part]);
    if (settled) return [
      ...settled.reasoning.map((content): TraceEntry => ({ type: "thinking", content })),
      ...settled.toolCalls.map((call): TraceEntry => ({ type: "tool", call })),
    ];
    const next = previous.slice();
    const toolIndices = new Map(next.flatMap((entry, index) => entry.type === "tool" ? [[entry.call.id, index] as const] : []));
    for (const source of [props.detail, props.live]) {
      if (!source) continue;
      for (const content of source.reasoning) {
        const index = next.findIndex((entry) => entry.type === "thinking" &&
          (entry.content.startsWith(content) || content.startsWith(entry.content)));
        const earlier = next[index];
        if (!earlier) next.push({ type: "thinking", content });
        else if (earlier.type === "thinking" && content.length > earlier.content.length) {
          next[index] = { type: "thinking", content };
        }
      }
      for (const call of source.toolCalls) {
        const index = toolIndices.get(call.id);
        if (index === undefined) {
          toolIndices.set(call.id, next.length);
          next.push({ type: "tool", call });
          continue;
        }
        const existing = next[index] as Extract<TraceEntry, { type: "tool" }>;
        next[index] = { type: "tool", call: mergeToolCall(existing.call, call) };
      }
    }
    return next;
  }, []);
  const rows = createMemo(() => {
    const activity: ActivityStep[] = [];
    const apps: ToolRow[] = [];
    for (const entry of entries()) {
      if (entry.type === "thinking") {
        activity.push(entry);
        continue;
      }
      const row = feedToolRow(entry.call, props.timestamp);
      if (row.result?.view) apps.push(row);
      if (!row.result?.view || entry.call.parentToolCallId) activity.push(feedToolStep(entry.call));
    }
    return { activity, apps };
  });
  const answerCalls = createMemo(() => entries().flatMap((entry) => entry.type === "tool" ? [entry.call] : []));
  return <>
    <Show when={rows().activity.length || props.waiting || props.pendingLabel}>
      <Activity steps={markActive(rows().activity, running())} mode={props.mode} running={running()}
        stopped={props.stopped} failedWithoutReply={props.failedWithoutReply} pendingLabel={props.pendingLabel}
        openKey="0" disclosures={props.disclosures} agentRuns={props.agentRuns} answerCalls={answerCalls()} />
      <FeedDispatchRows {...props} items={rows().activity} />
    </Show>
    <Index each={rows().apps}>{(row) => <FeedAppRow {...props} row={row()} />}</Index>
  </>;
}

type TextPart = { type: "text"; text: string; timestamp?: number; liveTimestamp?: number };
export type AnswerPart = Exclude<FeedPart, { type: "text" }> | TextPart;
type AnswerRow = TextPart | { type: "app"; row: ToolRow } | { type: "activity"; items: ActivityStep[] };

function orderedAnswerParts(item: Assistant, detail: FeedDetail, live: FeedLive | undefined, previous?: AnswerPart[]): AnswerPart[] | undefined {
  if (!detail.parts?.length) return;
  const sameText = detail.text === item.text;
  const fresh = sameText && detail.toolCalls.length === item.toolCallCount;
  // The HTTP detail can read a later revision than the current live frame.
  const ahead = sameText ? detail.toolCalls.length > item.toolCallCount
    : detail.text.startsWith(item.text ? item.text + "\n" : "");
  const currentLive = ahead ? undefined : live;
  const liveCalls = new Map(currentLive?.toolCalls.map((call) => [call.id, call]));
  const previousCalls = new Map(previous?.flatMap((part) => part.type === "tool" ? [[part.call.id, part.call] as const] : []));
  const storedIds = new Set(detail.toolCalls.map(({ id }) => id));
  const unmatched = fresh ? [...liveCalls.values()].filter(({ id }) => !storedIds.has(id)) : [];
  const children = new Map<string, FeedToolCall[]>();
  const topLevel = new Set<string>();
  for (const call of unmatched) {
    const parent = call.parentToolCallId;
    if (!parent || (!storedIds.has(parent) && !liveCalls.has(parent))) topLevel.add(call.id);
    else {
      const siblings = children.get(parent) ?? [];
      siblings.push(call);
      children.set(parent, siblings);
    }
  }
  const parts: AnswerPart[] = [];
  const appendCall = (call: FeedToolCall) => {
    parts.push({ type: "tool", call });
    const nested = children.get(call.id);
    children.delete(call.id);
    nested?.forEach(appendCall);
  };
  const liveThoughts = currentLive?.parts?.filter((part): part is ThinkingPart => part.type === "thinking") ?? [];
  const storedThoughts = detail.parts.filter((part): part is ThinkingPart => part.type === "thinking");
  for (const part of detail.parts) {
    if (part.type === "thinking") {
      const current = liveThoughts.find((thought) => sameThought(thought, part));
      parts.push(current ? { ...part, ...current, endedAt: current.endedAt ?? part.endedAt } : part);
    } else if (part.type === "text") parts.push(part);
    else {
      // The next generation can clear the live tool list before detail refreshes.
      const earlier = previousCalls.get(part.call.id);
      const stored = earlier ? mergeToolCall(earlier, part.call) : part.call;
      const update = liveCalls.get(part.call.id);
      appendCall(update ? mergeToolCall(stored, update) : stored);
    }
  }
  // The frame can contain more stored text while its detail is in flight.
  const prefix = detail.text ? detail.text + "\n" : "";
  const extraText = !sameText && item.text.startsWith(prefix) ? item.text.slice(prefix.length) : undefined;
  if (currentLive?.parts) {
    if (extraText) parts.push({ type: "text", text: extraText });
    const storedText = new Set(detail.parts.flatMap((part) => part.type === "text" ? [part.text] : []));
    // The live round continues in the order it happened.
    for (const part of currentLive.parts) {
      if (part.type === "tool") {
        if (topLevel.delete(part.call.id)) appendCall(liveCalls.get(part.call.id)!);
      } else if (part.type === "thinking") {
        if (!storedThoughts.some((thought) => sameThought(thought, part))) parts.push(part);
      } else if (!storedText.has(part.text)) parts.push({ type: "text", text: part.text });
    }
    liveCalls.forEach((call, id) => { if (topLevel.delete(id)) appendCall(call); });
    return parts;
  }
  for (const id of topLevel) appendCall(liveCalls.get(id)!);
  if (extraText) parts.push({ type: "text", text: extraText });
  const lastText = parts.findLast((part) => part.type === "text")?.text;
  for (const thinking of currentLive?.reasoning ?? []) parts.push({ type: "thinking", thinking });
  if (currentLive?.text && currentLive.text !== lastText) parts.push({ type: "text", text: currentLive.text });
  return parts;
}

/** Live text has no stored time yet. */
function liveAnswerParts(parts: FeedPart[]): AnswerPart[] {
  return parts.map((part) => part.type === "text" ? { type: "text", text: part.text, liveTimestamp: part.timestamp } : part);
}

/** Retain ordered live parts until detail can anchor the current round in storage. */
function continueLiveAnswer(held: AnswerPart[], frame: FeedLive): AnswerPart[] {
  const incoming: AnswerPart[] = frame.parts?.length ? liveAnswerParts(frame.parts) : [
    ...frame.reasoning.map((thinking): ThinkingPart => ({ type: "thinking", thinking })),
    ...frame.toolCalls.map((call): AnswerPart => ({ type: "tool", call })),
    ...(frame.text ? [{ type: "text" as const, text: frame.text }] : []),
  ];
  const parts = held.slice();
  let cursor = -1;
  for (const part of incoming) {
    const index = parts.findIndex((previous, position) => {
      if (position <= cursor) return false;
      if (part.type === "tool") return previous.type === "tool" && previous.call.id === part.call.id;
      if (part.type === "thinking") return previous.type === "thinking" && sameThought(previous, part);
      if (previous.type !== "text") return false;
      const timestamp = part.liveTimestamp ?? part.timestamp;
      const previousTimestamp = previous.liveTimestamp ?? previous.timestamp;
      // The gateway starts a new text block each generation. Similar wording
      // does not identify a draft when the two known timestamps differ.
      if (timestamp !== undefined && previousTimestamp !== undefined && timestamp !== previousTimestamp) return false;
      return part.text.startsWith(previous.text) || previous.text.startsWith(part.text);
    });
    if (index < 0) {
      cursor = cursor < 0 ? parts.length : cursor + 1;
      parts.splice(cursor, 0, part);
      continue;
    }
    const previous = parts[index];
    cursor = index;
    if (part.type === "tool" && previous.type === "tool") {
      parts[index] = { type: "tool", call: mergeToolCall(previous.call, part.call) };
    } else if (part.type === "thinking" && previous.type === "thinking") {
      const thinking = part.thinking.length >= previous.thinking.length ? part.thinking : previous.thinking;
      parts[index] = { ...previous, ...part, thinking, endedAt: part.endedAt ?? previous.endedAt };
    } else if (part.type === "text" && previous.type === "text" && part.text.length >= previous.text.length) {
      parts[index] = { ...previous, ...part };
    }
  }
  return parts;
}

/** Adds the settled final reply to held live parts: it replaces a trailing draft, or follows a trailing tool call. */
function settledFinal(parts: AnswerPart[], stored: string): AnswerPart[] {
  // An empty final reply drops all narration, as the settled message does.
  if (!stored) return parts.filter((part) => part.type !== "text");
  const endsOnText = parts.at(-1)?.type === "text";
  const narration = parts.filter((part) => part.type === "text");
  let rest = stored;
  for (const part of endsOnText ? narration.slice(0, -1) : narration) {
    if (!rest.startsWith(part.text)) return parts;
    rest = rest.slice(part.text.length).replace(/^\n/, "");
  }
  if (!endsOnText) return rest ? [...parts, { type: "text", text: rest }] : parts;
  return parts.map((part, index) => index === parts.length - 1 ? { type: "text", text: rest } : part);
}

export function lastActivityFailed(parts: AnswerPart[]) {
  const calls = new Set(parts.flatMap((part) => part.type === "tool" ? [part.call.id] : []));
  const last = parts.findLast((part) => part.type === "thinking" || (part.type === "tool" &&
    (!part.call.parentToolCallId || !calls.has(part.call.parentToolCallId))));
  return last?.type === "tool" && activityCallState(last.call) === "failed";
}

export function feedActivityRows(parts: AnswerPart[], options: { timestamp: number; pendingLabel?: string; showApps: boolean }): AnswerRow[] {
  const rows: AnswerRow[] = [];
  const append = (item: ActivityStep) => {
    const last = rows.at(-1);
    if (last?.type === "activity") last.items.push(item);
    else rows.push({ type: "activity", items: [item] });
  };
  const nestedApps: Extract<AnswerRow, { type: "app" }>[] = [];
  for (const part of parts) {
    if (part.type !== "tool" || !part.call.parentToolCallId) rows.push(...nestedApps.splice(0));
    if (part.type === "text") {
      if (part.text) rows.push(part);
    } else if (part.type === "thinking") {
      append(thinkingStep(part));
    } else {
      const app = options.showApps ? feedToolRow(part.call, options.timestamp) : undefined;
      if (!app?.result?.view || part.call.parentToolCallId) append(feedToolStep(part.call));
      if (app?.result?.view) (part.call.parentToolCallId ? nestedApps : rows).push({ type: "app", row: app });
    }
  }
  rows.push(...nestedApps);
  if (options.pendingLabel && rows.at(-1)?.type !== "activity") {
    rows.push({ type: "activity", items: [] });
  }
  return rows;
}

function FeedAnswerParts(props: TranscriptProps & ActivityContext & {
  parts: AnswerPart[];
  timestamp: number;
  running: boolean;
  renderText: (part: Accessor<TextPart>, last: Accessor<boolean>, ordinal: Accessor<number>) => JSX.Element;
  renderFooter: () => JSX.Element;
}) {
  const rows = createMemo(() => feedActivityRows(props.parts, {
    timestamp: props.timestamp, pendingLabel: props.running ? props.pendingLabel : undefined, showApps: true,
  }));
  const lastText = createMemo(() => rows().findLastIndex((row) => row.type === "text"));
  const answerCalls = createMemo(() => props.parts.flatMap((part) => part.type === "tool" ? [part.call] : []));
  /** The first text after worker rows names the sender again. */
  const followsWorkers = (index: number) => {
    const earlier = rows().slice(0, index);
    return earlier.slice(earlier.findLastIndex((row) => row.type === "text") + 1)
      .some((row) => row.type === "activity" && hasWorkerRows(props.subagents, row.items));
  };
  return <>
    <Index each={rows()}>{(row, index) => {
      const current = <T extends AnswerRow["type"],>(type: T) => {
        const answerRow = row();
        return answerRow.type === type ? answerRow as Extract<AnswerRow, { type: T }> : undefined;
      };
      const streaming = () => props.running && rows().slice(index + 1).every((candidate) => candidate.type === "app");
      const groupPosition = () => rows().slice(0, index).filter((candidate) => candidate.type === "activity").length;
      return <>
        <Show when={current("activity")}>
          {(group) => <>
            <Activity steps={markActive(group().items, streaming())} mode={props.mode} running={streaming()}
              pendingLabel={streaming() ? props.pendingLabel : undefined}
              stopped={props.stopped && !rows().slice(index + 1).some((candidate) => candidate.type === "activity") ? true : undefined}
              failedWithoutReply={props.failedWithoutReply && !rows().slice(index + 1).some((candidate) => candidate.type === "activity")}
              openKey={String(groupPosition())} disclosures={props.disclosures}
              agentRuns={props.agentRuns} answerCalls={answerCalls()} />
            <FeedDispatchRows {...props} items={group().items} />
          </>}
        </Show>
        <Show when={current("app")}>
          {(app) => <FeedAppRow {...props} row={app().row} />}
        </Show>
        <Show when={current("text")}>
          {(part) => <>
            <Show when={followsWorkers(index) && props.head}>{(head) => <ReplyHeadRow head={head()} />}</Show>
            {props.renderText(part, () => lastText() === index,
              () => rows().slice(0, index).filter((candidate) => candidate.type === "text").length)}
          </>}
        </Show>
      </>;
    }}</Index>
    <Show when={lastText() === -1}>{props.renderFooter()}</Show>
  </>;
}

const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const fullFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });
const weekdayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const dayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" });
const yearDayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" });

/** Rows show the time only; the day lives in the separator above them. */
function FeedTime(props: { timestamp: number; sender?: string }) {
  return <time datetime={new Date(props.timestamp).toISOString()} title={[props.sender, fullFormatter.format(props.timestamp)].filter(Boolean).join(" · ")}>
    {timeFormatter.format(props.timestamp)}
  </time>;
}

const submissionLabels = {
  steer: { icon: "corner-down-right", live: "Steering", history: "Steered" },
  queue: { icon: "clock", live: "Queued", history: "" },
  interrupt: { icon: "hand", live: "Interrupting", history: "Interrupted" },
} as const;

function SubmissionLabel(props: { mode?: InTurnMode; live: boolean; agentName?: string; standalone?: boolean }) {
  const agent = () => props.agentName || "the agent";
  const subject = () => props.agentName || "The agent";
  const tooltip = (mode: InTurnMode) => {
    switch (mode) {
      case "steer": return `Sent into ${agent()}'s current turn. ${subject()} reads it before the next step.`;
      case "queue": return `${subject()} answers this after finishing the current turn.`;
      case "interrupt": return `Stopped ${agent()}'s current turn. It starts again from this message.`;
    }
  };

  return <Show when={props.mode}>{(mode) => <>
    {!props.standalone && " · "}<span class="feed-submission-mode" classList={{ "is-live": props.live }} title={tooltip(mode())}>
      <Icon name={submissionLabels[mode()].icon} aria-hidden="true" />
      {props.live ? submissionLabels[mode()].live
        : mode() === "interrupt" ? `Interrupted ${agent()}` : submissionLabels[mode()].history}
    </span>
  </>}</Show>;
}

function startOfDay(timestamp: number) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** The current local day, kept fresh across midnight and when a sleeping tab wakes up. */
function createToday() {
  const [today, setToday] = createSignal(startOfDay(Date.now()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    setToday(startOfDay(Date.now()));
    clearTimeout(timer);
    const next = new Date(today());
    next.setDate(next.getDate() + 1);
    timer = setTimeout(refresh, Math.max(1000, next.getTime() - Date.now() + 1000));
  };
  refresh();
  const wake = () => { if (document.visibilityState === "visible") refresh(); };
  document.addEventListener("visibilitychange", wake);
  onCleanup(() => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", wake);
  });
  return today;
}

export function formatFeedDay(timestamp: number, now = Date.now(), options?: { recentWeekdays?: boolean }) {
  const day = startOfDay(timestamp);
  const today = startOfDay(now);
  if (day === today) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === yesterday.getTime()) return "Yesterday";
  if (options?.recentWeekdays && day < yesterday.getTime()) {
    const earliest = new Date(today);
    earliest.setDate(earliest.getDate() - 6);
    if (day >= earliest.getTime()) return weekdayFormatter.format(day);
  }
  const sameYear = new Date(day).getFullYear() === new Date(today).getFullYear();
  return (sameYear ? dayFormatter : yearDayFormatter).format(day);
}

function MemoryRefreshed(props: { seam: Extract<FeedItem, { role: "seam" }> }) {
  const [open, setOpen] = createSignal(false);
  const [below, setBelow] = createSignal(false);
  let root!: HTMLDivElement;
  let pointer = "";
  const show = () => {
    const scroller = root.closest(".messages") ?? document.documentElement;
    setBelow(root.getBoundingClientRect().top - scroller.getBoundingClientRect().top < 200);
    setOpen(true);
  };
  const indexed = () => props.seam.carried.indexed;
  const tip = () => `${props.seam.id}-tip`;
  return <div ref={root} class="feed-refresh" classList={{ open: open() }}
    onPointerEnter={(event) => { if (event.pointerType === "mouse") show(); }}
    onPointerLeave={(event) => { if (event.pointerType === "mouse") setOpen(false); }}
    onFocusOut={(event) => { if (!root.contains(event.relatedTarget as Node | null)) setOpen(false); }}
    onKeyDown={(event) => { if (event.key === "Escape" && open()) { event.stopPropagation(); setOpen(false); } }}>
    <button type="button" class="feed-refresh-label" aria-describedby={tip()} aria-expanded={open()}
      onPointerDown={(event) => { pointer = event.pointerType; }}
      // A press focuses the button just before its click: let the click decide, so a tap is not undone.
      onFocus={() => { if (!pointer) show(); }}
      // A mouse already opened it on hover; taps and keyboard toggle it.
      onClick={() => { if (pointer !== "mouse" && open()) setOpen(false); else show(); pointer = ""; }}>
      <Icon name="refresh-cw" aria-hidden="true" /><span>Memory refreshed · <FeedTime timestamp={props.seam.timestamp} /></span>
    </button>
    <div class="feed-refresh-tip" id={tip()} role="tooltip" classList={{ below: below() }}>
      <b>Working memory tidied up</b>
      Carried over:
      <ul role="list">
        <li><Icon name="check" aria-hidden="true" />Notes: open loops, decisions and the plan</li>
        <li><Icon name="check" aria-hidden="true" />Recent messages, word for word</li>
        <Show when={indexed() > 0}>
          <li><Icon name="check" aria-hidden="true" />{indexed()} older request{indexed() === 1 ? "" : "s"} indexed to look up</li>
        </Show>
      </ul>
      Nothing was deleted. Everything above is still here and can be looked up.
    </div>
  </div>;
}

type FeedEvent = Extract<FeedItem, { role: "event" }>;

const surfaceNames = { slack: "Slack", mattermost: "Mattermost", discord: "Discord" } as const;

function SubagentReportRow(props: { item: Extract<FeedEvent, { kind: "subagent" }>; workers?: boolean; chat?: ChatSubagents }) {
  const [expanded, setExpanded] = createSignal(false);
  const status = () => subagentStatuses[props.item.status];
  const gist = createMemo(() => subagentGist(props.item));
  /** How long the worker ran, when the chat knows its run. */
  const took = () => {
    const run = props.workers ? props.chat?.byId().get(props.item.run) : undefined;
    if (!run?.finishedAt) return;
    const elapsed = subagentElapsed(Date.parse(run.startedAt), Date.parse(run.finishedAt));
    return `${props.item.status === "done" ? " in " : " after "}${elapsed}`;
  };
  const { feedback, copy } = createCopyFeedback(async () => {
    await navigator.clipboard.writeText(props.item.run);
    return true;
  });
  return <div class="feed-subagent" data-status={props.item.status}>
    <button class="feed-subagent-toggle" type="button" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
      <Icon name="chevron-right" class="feed-subagent-chevron" aria-hidden="true" />
      <Icon name={status().icon} class="feed-subagent-status" role="img" aria-label={status().label} />
      <span class="feed-subagent-summary">
        {props.workers ? "" : "Subagent "}<b>{props.item.label}</b> {status().verb}{took()}
        <Show when={!expanded() && gist()}><span class="feed-subagent-gist"> · {gist()}</span></Show>
      </span>
      <FeedTime timestamp={props.item.timestamp} />
    </button>
    <Show when={expanded()}>
      <div class="feed-subagent-details">
        <div class="feed-subagent-body">
          <Show when={props.item.error}><p class="feed-subagent-error">{props.item.error}</p></Show>
          <Show when={props.item.text}>
            <AssistantText class="feed-subagent-markdown markdown-content" text={props.item.text} />
          </Show>
          <Show when={props.item.instruction}><p class="feed-subagent-instruction">{props.item.instruction}</p></Show>
        </div>
        <div class="feed-subagent-footer">
          <button type="button" class="subagent-link" aria-label="Copy run ID" title={props.item.run}
            data-feedback={feedback() || undefined} onClick={copy}>
            <span role="status">{feedback() || "Copy run ID"}</span>
          </button>
        </div>
      </div>
    </Show>
  </div>;
}

/** The line in place of the bubble of a message that a trigger sent. */
function TriggerLine(props: { item: Extract<FeedItem, { role: "user" }> & { trigger: object } }) {
  const [expanded, setExpanded] = createSignal(false);
  return <div class="feed-subagent feed-trigger">
    <button class="feed-subagent-toggle" type="button" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
      <Icon name="chevron-right" class="feed-subagent-chevron" aria-hidden="true" />
      <Icon name={props.item.trigger.kind === "webhook" ? "webhook" : "calendar-clock"} class="feed-subagent-status" aria-hidden="true" />
      <span class="feed-subagent-summary">
        <b>{props.item.sender}</b> woke this project<Show when={props.item.trigger.about}>{(about) => <> · {about()}</>}</Show>
      </span>
      <FeedTime timestamp={props.item.timestamp} />
    </button>
    <Show when={expanded()}>
      <div class="feed-subagent-details">
        {/* A part of this text comes from outside: never Markdown or HTML. */}
        <div class="feed-subagent-body"><p>{props.item.text}</p></div>
      </div>
    </Show>
  </div>;
}

function FeedEventRow(props: {
  agentId: string; item: FeedEvent; agentRuns?: AgentRunMaps; onReopenThread?: (id: string) => void; reopenable?: (id: string) => boolean; busy?: boolean; workers?: boolean; subagents?: ChatSubagents;
}) {
  if (props.item.kind === "subagent") return <SubagentReportRow item={props.item} workers={props.workers} chat={props.subagents} />;
  if (props.item.kind === "agent-reports") {
    const reports = () => props.item.kind === "agent-reports" ? props.item.reports : [];
    return <AgentReportRows reports={reports()} avatar={(run) => props.agentRuns?.byId().get(run)?.avatar}
      time={(timestamp) => <FeedTime timestamp={timestamp} />} />;
  }
  if (props.item.kind === "subagent-completion") {
    const { label, status, durationMs, timestamp } = props.item;
    const appearance = subagentStatuses[status];
    return <div class="feed-subagent" data-status={status}>
      <div class="feed-subagent-completion">
        <Icon name={appearance.icon} class="feed-subagent-status" role="img" aria-label={appearance.label} />
        <span class="feed-subagent-summary">{props.workers ? "" : "Subagent "}<b>{label}</b> {appearance.verb}</span>
        <span class="subagent-elapsed">{subagentElapsed(0, durationMs)}</span>
        <FeedTime timestamp={timestamp} />
      </div>
    </div>;
  }
  const thread = () => props.item.kind === "thread-closed" ? props.item : undefined;
  const run = () => props.item.kind === "background" ? props.item : undefined;
  const outcome = () => props.item.text.trim();
  return <div class="feed-event" data-kind={props.item.kind}>
    <Show when={thread()}>{(item) => <>
      <SurfaceLogo surface={item().surface} decorative />
      <span class="feed-event-text">
        {item().group ? "Group DM thread " : item().surface && item().surface !== "web" ? `${surfaceNames[item().surface as keyof typeof surfaceNames]} thread ` : "Thread "}
        <b>{item().title}</b> closed{outcome() ? ": " + outcome() : ""}
        <Show when={item().threadId && props.onReopenThread && props.reopenable?.(item().threadId!)}>
          {" · "}<button type="button" class="feed-event-link" disabled={props.busy}
            onClick={() => props.onReopenThread?.(item().threadId!)}>Reopen</button>
        </Show>
      </span>
      <FeedTime timestamp={item().timestamp} />
    </>}</Show>
    <Show when={run()}>{(item) => <>
      <Icon name={item().surface === "webhook" ? "webhook" : "calendar-clock"}
        role="img" aria-label={item().surface === "webhook" ? "Webhook" : "Scheduled job"} />
      <span class="feed-event-text">
        <b>{item().name}</b>
        {" "}{item().status === "done" ? (item().surface === "webhook" ? "ran from its webhook" : "ran on schedule")
          : item().status === "aborted" ? "stopped" : <span class="feed-event-warning">failed</span>}
        {item().status === "done" && outcome() ? " · " + outcome() : ""}
        {" · "}<A class="feed-event-link" href={`/chat/${encodeURIComponent(props.agentId)}?run=${encodeURIComponent(item().run)}`}>View run</A>
      </span>
      <FeedTime timestamp={item().timestamp} />
    </>}</Show>
  </div>;
}

const stepLabels = { pending: "Pending", in_progress: "In progress", stopped: "Not finished", completed: "Completed", attention: "Needs attention" };

// Once the turn is over nothing is in progress any more: a step the agent left
// running is shown as not finished instead of spinning forever. A lost feed is
// not a settled turn: the run may still be going, so the step stays in progress.
function TurnChecklist(props: { plan: TurnPlan; settled: boolean; running: boolean }) {
  const status = (step: TurnPlan["steps"][number]) => props.settled && step.status === "in_progress" ? "stopped" : step.status;
  return <div class="feed-plan">
    <div class="feed-plan-header">
      <span>Plan for this task</span>
      <span>{props.plan.steps.filter((step) => step.status === "completed").length} of {props.plan.steps.length} done</span>
    </div>
    <Show when={props.plan.explanation}>
      {(caption) => <div class="feed-plan-caption" title={caption()}>{caption()}</div>}
    </Show>
    <ul role="list" aria-label="Turn plan">
      <Index each={props.plan.steps}>{(step) => <li data-status={status(step())}>
        <span class="feed-plan-marker" role="img" aria-label={stepLabels[status(step())]} data-status={status(step())} data-live={props.running ? "" : undefined}>
          <Show when={status(step()) === "in_progress" && props.running}><ThreadWorking decorative /></Show>
          <Show when={step().status === "completed"}><Icon name="check" size={14} aria-hidden="true" /></Show>
          <Show when={step().status === "attention"}><Icon name="exclamation-mark" size={14} aria-hidden="true" /></Show>
        </span>
        <div>
          <span>{step().text}</span>
          <Show when={step().note}>{(note) => <div class="feed-plan-note">{note()}</div>}</Show>
        </div>
      </li>}</Index>
    </ul>
  </div>;
}

const FIRST_ROWS = 6;
const ROW_STEP = 4;
const whenIdle = globalThis.requestIdleCallback ?? ((callback: () => void) => setTimeout(callback, 16));
const cancelIdle = globalThis.cancelIdleCallback ?? clearTimeout;

function scrollParent(element: HTMLElement | undefined): HTMLElement | undefined {
  for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
}

/** The keys to draw now. Rows that join above keep the visible text in place. */
function createTailFirst(props: { enabled?: boolean; held?: () => boolean; keys: string[]; showAll: boolean; row: (key: string) => HTMLElement | undefined }) {
  // The first drawn key. Undefined before the first items; null when every row is drawn.
  let oldest: string | null | undefined = props.enabled ? undefined : null;
  const [step, nextStep] = createSignal(undefined, { equals: false });
  const drawn = createMemo(() => {
    step();
    const { keys } = props;
    if (oldest === undefined && keys.length) oldest = keys.at(-FIRST_ROWS) ?? null;
    const from = oldest && !props.showAll ? keys.indexOf(oldest) : 0;
    if (from > 0) return keys.slice(from);
    if (keys.length) oldest = null;
    return keys;
  });
  const drawOlder = () => {
    const row = props.row(oldest!);
    const scroller = scrollParent(row);
    const top = row?.getBoundingClientRect().top;
    oldest = props.keys[props.keys.indexOf(oldest!) - ROW_STEP] ?? null;
    nextStep();
    if (scroller) scroller.scrollTop += row!.getBoundingClientRect().top - top!;
  };
  let frame = 0;
  let idle: ReturnType<typeof whenIdle> | undefined;
  const schedule = () => {
    idle = undefined;
    // A pending scroll restore measured the old layout. It would count the new rows as a scroll of the reader.
    if (oldest && !props.held?.()) drawOlder();
    if (oldest) idle = whenIdle(schedule);
  };
  createEffect(on(drawn, () => {
    if (!oldest || frame) return;
    // The first frame must fill the view with a margin, also when the messages are short.
    const scroller = scrollParent(props.row(oldest));
    // Solid adds the rows after this effect, and then runs it again: only then is the new height known.
    // Three views: at the end of a shorter list, the chat is near enough to the top to read older messages.
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight * 3) {
      drawOlder();
      return;
    }
    // Idle time can come before the first paint; a frame callback cannot.
    frame = requestAnimationFrame(() => { idle = whenIdle(schedule); });
  }));
  onCleanup(() => {
    cancelAnimationFrame(frame);
    if (idle !== undefined) cancelIdle(idle as number);
  });
  return drawn;
}

export function FeedTranscript(props: TranscriptProps & {
  feed: ReturnType<typeof createFeedWindow>;
  details: ReturnType<typeof createFeedDetails>;
  sending: boolean;
  /** For a feed that opens at its bottom: draw the last rows in the first frame and the older ones when the browser is idle. */
  tailFirst?: boolean;
  /** The parent is about to restore the scroll position. */
  scrollHeld?: () => boolean;
  flashing?: string;
  /** Skip a repeated first day label when a thread's source already shows that day. */
  precedingTimestamp?: number;
  /** Treat the last answer as still running when no live frame says so, as in a run that is read by polling. */
  runningTail?: boolean;
  showUserActions?: boolean;
  onStartThread?: (messageId: string) => void;
  /** Label and tooltip of the thread button. Agent chat: "Start a thread from here". */
  threadLabel?: string;
  /** Icon for the thread button. Agent chat uses the Git branch icon. */
  threadIcon?: IconName;
  /** Per-row eligibility for the thread button. A message that already has a thread offers none. */
  canStartThread?: (messageId: string) => boolean;
  /** Rendered under a message, after its actions: the room's link to the thread that started there. */
  threadLink?: (messageId: string) => JSX.Element;
  onReopenThread?: (threadId: string) => void;
  reopenable?: (threadId: string) => boolean;
  threadActionBusy?: boolean;
  resolveUserAttachmentUrl?: UserAttachmentUrl;
  showAttachmentCards?: boolean;
  userContent?: (item: Accessor<Extract<FeedItem, { role: "user" }>>,
    images: ReturnType<typeof createUserImages> & { resolveUrl?: UserAttachmentUrl }) => JSX.Element;
  roomReplyFiles?: (detail: FeedDetail) => JSX.Element;
  /** A private chat draws the `openui-lang` blocks of its replies. A room keeps them as code. */
  drawBlocks?: boolean;
  /** The person can change the controls of a drawn block. Off shows them with their start values. */
  controls?: boolean;
  /** Sends the answer of a `Button`. It rejects with the text to show below the button. */
  onAnswer?: (answer: ChatAnswer, sentence: string, clientSendId: string) => Promise<void>;
  /** In a room: the name on the line of an answered page, when another member answered. */
  answeredBy?: (answered: Answered) => string | undefined;
  /** Room feeds: draws the text of a reply that mentions agents. */
  /** Accessors, so a change of the reply does not draw its blocks again. */
  assistantContent?: (item: () => Extract<FeedItem, { role: "assistant" }>, text: () => string, drawing: () => Drawing | false | undefined) => JSX.Element;
  isViewer?: (item: Extract<FeedItem, { role: "user" }>) => boolean;
  assistantAvatar?: (item: Extract<FeedItem, { role: "assistant" }>) => JSX.Element;
  /** Room reply action, immediately after Copy. */
  assistantReplyAction?: (item: Extract<FeedItem, { role: "assistant" }>) => JSX.Element;
  /** Extra buttons in a reply's action row, after Copy and the thread button. */
  assistantActions?: (item: Extract<FeedItem, { role: "assistant" }>) => JSX.Element;
}) {
  const live = createMemo(() => props.feed.detached() ? null : props.feed.live());
  const running = createMemo(() => !!live());
  const lastUserId = createMemo(() => props.feed.items().findLast((item) => item.role === "user")?.id);
  const livePlan = createMemo(() => live()?.plan);
  const today = createToday();
  const direct = () => !props.userAvatar && !props.showAssistantSender;
  type Turn = { key: string; plan?: TurnPlan; previousSegment?: string };
  type Transcript = { rows: Map<string, FeedItem | undefined>; days: Map<string, string>; active?: Turn; interrupted?: Turn };
  const transcript = createMemo((prior: Transcript | undefined): Transcript => {
    const rows = new Map<string, FeedItem | undefined>();
    let turn = "answer:";
    let previousSegment: string | undefined;
    for (const item of props.feed.items()) {
      if (item.role === "assistant") {
        // Two stored answers in one turn keep their own rows.
        const held = rows.get(turn);
        if (held && held.id !== item.id) turn = "answer:" + item.id;
        rows.set(turn, item);
      } else {
        rows.set(item.id, item);
        if (item.role === "seam") {
          // Keep the earlier answer in place when the run continues below the divider.
          if (rows.get(turn)?.role === "assistant") previousSegment = turn;
          turn = "answer:" + item.id;
        } else if (item.role === "user" || item.role === "failure" || (item.role === "event" && (item.kind === "subagent" || item.kind === "agent-reports"))) {
          previousSegment = undefined;
          turn = "answer:" + item.id;
        }
      }
    }
    const polled = props.runningTail && rows.get(turn)?.role === "assistant" ? { key: turn, plan: undefined, previousSegment } : undefined;
    const active = running() ? { key: turn, plan: livePlan(), previousSegment } : polled;
    // Only feed_end preserves the last live turn; normal settlement uses storage.
    const interrupted = props.feed.lost() ? prior?.interrupted ?? prior?.active : undefined;
    // Keep the same answer slot even if it has no stored message yet.
    const answerKey = (active ?? interrupted)?.key;
    if (answerKey && !rows.has(answerKey)) rows.set(answerKey, undefined);
    // A day label sits above the first row of each local day, pending sends included.
    const now = today();
    const days = new Map<string, string>();
    let previous = props.precedingTimestamp === undefined ? undefined : startOfDay(props.precedingTimestamp);
    const label = (key: string, timestamp: number) => {
      const day = startOfDay(timestamp);
      if (day !== previous) days.set(key, formatFeedDay(timestamp, now, { recentWeekdays: direct() }));
      previous = day;
    };
    for (const [key, item] of rows) label(key, item?.timestamp ?? Math.max(now, previous ?? 0));
    if (!props.feed.detached()) props.feed.pendingSends().forEach((send, index) => label(`pending:${index}`, send.timestamp));
    return { rows, days, active, interrupted };
  });
  const visible = new Map<Element, (visible: boolean) => void>();
  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) visible.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: "400px 0px" })
    : undefined;
  onCleanup(() => observer?.disconnect());
  // A result may settle without changing the answer text or tool count.
  const liveActivity = createMemo(() => {
    const current = props.feed.live();
    return current && JSON.stringify([current.runId, current.toolCalls.map(({ id, status }) => [id, status])]);
  });
  const showWorking = () => {
    if (live()) return false;
    const last = props.feed.items().at(-1);
    return !!props.feed.pendingSends().length || (props.sending && (!last || last.role === "user"));
  };

  // Without hover, a tap on a message shows its action row. One row is open at a time.
  const [actionsOpen, setActionsOpen] = createSignal<string>();
  const toggleActions = (key: string, event: MouseEvent) => {
    if ((event.target as Element).closest("button, a, input, textarea, select, summary, [role=button]")) return;
    setActionsOpen((open) => open === key ? undefined : key);
  };

  const threadLabel = () => props.threadLabel ?? "Start a thread from here";
  const StartThreadButton = (button: { id: string }) => (
    <Show when={props.onStartThread && (props.canStartThread?.(button.id) ?? true)}>
      <button type="button" class="copy-button feed-branch-button icon-tip" disabled={props.threadActionBusy}
        data-tip={threadLabel()} aria-label={threadLabel()}
        onClick={() => props.onStartThread?.(button.id)}>
        <Icon name={props.threadIcon ?? "git-branch"} aria-hidden="true" />
      </button>
    </Show>
  );

  const rowElements = new Map<string, HTMLElement>();
  const allKeys = createMemo(() => [...transcript().rows.keys()]);
  const keys = createTailFirst({
    enabled: props.tailFirst,
    held: () => !!props.scrollHeld?.(),
    get keys() { return allKeys(); },
    // A jump looks for its message in the page.
    get showAll() { return !!props.feed.flash(); },
    row: (key) => rowElements.get(key),
  });

  return <>
    <Show when={props.feed.status() === "loading" && !props.feed.items().length}>
      <div class="feed-notice" role="status">Loading messages…</div>
    </Show>
    <Show when={props.feed.status() === "not-found"}><div class="feed-notice" role="status">Message not found.</div></Show>
    <Show when={props.feed.status() === "error"}><div class="feed-notice" role="alert">Could not load messages.</div></Show>
    <For each={keys()}>{(key) => {
      const item = createMemo(() => transcript().rows.get(key));
      const isRunning = createMemo(() => transcript().active?.key === key);
      const activity = () => isRunning() ? live() ?? undefined : undefined;
      const [near, setNear] = createSignal(false);
      const disclosures = new Map<string, boolean>();
      const values = new Map<string, unknown>();
      // Beside the values, so a press keeps its state and send ID when the row mounts again.
      const [press, setPress] = createSignal<{ button: string; pending: boolean; error?: string }>();
      let attempt: { key: string; id: string } | undefined;
      let focusPressed = false;
      const observe = (row: HTMLElement) => {
        visible.set(row, setNear);
        rowElements.set(key, row);
        observer?.observe(row);
        onCleanup(() => {
          observer?.unobserve(row);
          visible.delete(row);
          rowElements.delete(key);
        });
      };
      createEffect(() => {
        const message = item();
        if (near() && message) props.details.load(message, isRunning() ? liveActivity() ?? undefined : undefined);
      });
      const assistant = () => {
        const current = item();
        return current?.role === "assistant" ? current : undefined;
      };
      const assistantSender = () => props.showAssistantSender ? assistant()?.sender : undefined;
      const detail = createMemo(() => {
        const message = assistant();
        return message && props.details.get(message);
      });
      const settledDetail = createMemo(() => {
        const message = assistant();
        return !isRunning() && message ? props.details.get(message, "settled") : undefined;
      });
      const timedAssistant = () => {
        const message = assistant();
        return message && (!isRunning() || message.text || message.deliveries?.length) ? message : undefined;
      };
      const interrupted = () => transcript().interrupted?.key === key ? transcript().interrupted : undefined;
      const settled = () => !isRunning() && !interrupted();
      const answering: Answering = {
        record: () => assistant()?.answered,
        otherName: () => {
          const record = assistant()?.answered;
          return record && props.answeredBy?.(record);
        },
        open: () => !!props.onAnswer && settled() && !!assistant() && !assistant()!.answered,
        pending: () => !!press()?.pending,
        error: (button) => press()?.button === button ? press()!.error : undefined,
        press: (button, sentence, pressed) => {
          const message = assistant();
          if (!message || !props.onAnswer || press()?.pending) return;
          const key = JSON.stringify([sentence, pressed]);
          if (attempt?.key !== key) attempt = { key, id: crypto.randomUUID() };
          focusPressed = true;
          setPress({ button, pending: true });
          props.onAnswer({ to: { message: message.id }, values: pressed }, sentence, attempt.id).then(
            () => setPress({ button, pending: false }),
            (error) => {
              focusPressed = false;
              setPress({ button, pending: false, error: (error instanceof Error && error.message) || "Could not send the message." });
            });
        },
        takeFocus: (block) => {
          if (!focusPressed || !press()?.button.startsWith(block)) return false;
          focusPressed = false;
          return true;
        },
      };
      const plan = () => {
        const current = transcript().active ?? transcript().interrupted;
        if (current?.plan && current.previousSegment === key) return undefined;
        return (current?.key === key ? current.plan : undefined) ?? assistant()?.plan;
      };
      const user = () => {
        const current = item();
        return current?.role === "user" ? current : undefined;
      };
      const seam = () => {
        const current = item();
        return current?.role === "seam" ? current : undefined;
      };
      const failure = () => {
        const current = item();
        return current?.role === "failure" ? current : undefined;
      };
      const event = () => {
        const current = item();
        return current?.role === "event" ? current : undefined;
      };
      const text = () => {
        const stored = assistant()?.text;
        const partial = activity()?.text;
        return stored && partial && stored !== partial ? stored + "\n" + partial : partial || stored;
      };
      // The settled final reply decides silence; narration before it does not.
      // Before detail loads (a reload), the item's `reply` is the final reply at the end of the joined text.
      const joined = () => {
        const all = text() ?? "";
        const reply = assistant()?.reply;
        return reply !== undefined && !activity()?.text && all.length > reply.length && all.endsWith(reply)
          ? { head: all.slice(0, all.length - reply.length).replace(/\n$/, ""), tail: reply }
          : { head: "", tail: all };
      };
      const finalText = () => orderedAnswer()?.parts.findLast((part) => part.type === "text")?.text ?? joined().tail;
      const silent = () => settled() && !assistant()?.stopped && isNoReply(finalText() ?? "");
      const timestamp = Date.now();
      // The last ordered live parts of this answer, kept for the window before its detail loads.
      const lastLive = createMemo((previous: FeedPart[] | undefined) => {
        const parts = activity()?.parts;
        return parts?.length ? parts : previous;
      });
      const orderedAnswer = createMemo((previous: { id: string; parts: AnswerPart[] } | undefined) => {
        const message = assistant();
        const loaded = detail();
        if (message && loaded) {
          const earlier = previous?.id === message.id && !settledDetail() ? previous.parts : undefined;
          const parts = orderedAnswerParts(message, loaded, activity(), earlier);
          return parts ? { id: message.id, parts } : undefined;
        }
        const frame = activity();
        if (!message && frame?.parts?.length) return { id: "live", parts: liveAnswerParts(frame.parts) };
        const held = previous && (previous.id === "live" || previous.id === message?.id)
          ? previous.parts : liveAnswerParts(lastLive() ?? []);
        if (message && frame && held.length) return { id: message.id, parts: continueLiveAnswer(held, frame) };
        if (message && !frame && held.length && (message.toolCallCount > 0 || message.hasTrace) &&
          held.filter((part) => part.type === "tool").length === message.toolCallCount) {
          return { id: message.id, parts: settledFinal(held, message.text) };
        }
      });
      const failedWithoutReply = () => {
        if (!settled() || assistant()?.stopped || (finalText()?.trim() && !silent())) return false;
        return lastActivityFailed(orderedAnswer()?.parts ??
          detail()?.toolCalls.map((call) => ({ type: "tool", call })) ?? []);
      };
      const flatLive = () => {
        const current = activity();
        const saved = assistant();
        // The live frame cannot locate a stored round before its detail arrives.
        return current && saved && !detail()
          ? { ...current, toolCalls: [], reasoning: saved.toolCallCount && saved.text ? [] : current.reasoning }
          : current;
      };
      const asked = createMemo(() => handedOffRuns([
        ...(orderedAnswer()?.parts.flatMap((part) => part.type === "tool" ? [part.call] : []) ?? []),
        ...(detail()?.toolCalls ?? []),
        ...(activity()?.toolCalls ?? []),
      ], props.agentRuns?.byCall(), isRunning()));
      /** The request of the group report that this reply answers, when the user wrote something since. */
      const repliesTo = () => {
        if (!key.startsWith("answer:") || !settled() || !assistant()) return;
        const source = transcript().rows.get(key.slice("answer:".length));
        return source?.role === "event" && source.kind === "agent-reports" && source.request?.later ? source.request : undefined;
      };
      // Only the final reply can be silent; narration before it never is.
      const quiet = (bubble: { footer: boolean }) => silent() && bubble.footer;
      const ReplyButtons = (reply: { message: Assistant }) => <>
        <CopyButton label="Copy reply" copy={() => writeReplyClipboard(formatAgentReply([reply.message.text]))} />
        {props.assistantReplyAction?.(reply.message)}
        <StartThreadButton id={reply.message.id} />
        {props.assistantActions?.(reply.message)}
      </>;
      const AnswerMessage = (bubble: {
        text?: string; timestamp?: number; footer: boolean; streaming?: boolean; textPart?: number;
      }) => {
        const replyTime = () => bubble.timestamp ?? (direct() && bubble.footer ? timedAssistant()?.timestamp : undefined);
        const Time = () => <Show when={!quiet(bubble) && !assistantSender() && replyTime() !== undefined}>
          <FeedTime timestamp={replyTime()!} sender={direct() ? assistant()?.sender || props.agentName : undefined} />
        </Show>;
        /** In a room, only the reply draws. The steps of its run stay text (`false`). */
        const drawing = (): Drawing | false | undefined => !direct() && !bubble.footer ? false : props.drawBlocks
          ? { live: !!bubble.streaming, controls: props.controls, answer: answering, disclosures, values, textPart: bubble.textPart } : undefined;
        return <div class="message assistant no-anim" classList={{ "full-message": props.mode === "full", streaming: bubble.streaming }}>
          <Show when={quiet(bubble)} fallback={
            <Show when={bubble.text}>{(content) =>
              <Show when={assistant()?.mentions?.length ? props.assistantContent : undefined} fallback={
                <AssistantText class="content markdown-content" text={content()} options={{ copyCode: true }}
                  drawing={drawing() || undefined} />
              }>
                {(draw) => <div class="content markdown-content">{draw()(() => assistant()!, content, drawing)}</div>}
              </Show>
            }</Show>
          }>
            <div class="feed-silent-reply" title="The agent decided this message needed no answer.">
              {assistantSender() || props.agentName || "The agent"} chose not to reply anything.
              <Show when={!assistantSender() && bubble.timestamp !== undefined}>
                {" "}<FeedTime timestamp={bubble.timestamp!} sender={direct() ? assistant()?.sender || props.agentName : undefined} />
              </Show>
            </div>
          </Show>
          <Show when={bubble.footer && plan()}>{(current) => <TurnChecklist plan={current()} settled={settled()} running={isRunning()} />}</Show>
          <Show when={bubble.footer && asked().length}><AskedRows runs={asked()} open={props.agentRuns?.open} openId={props.agentRuns?.openId?.()} conversations={props.agentRuns?.askedConversations?.()} /></Show>
          <Show when={(!quiet(bubble) && replyTime() !== undefined && !assistantSender())
            || (bubble.footer && timedAssistant() && (direct() && !quiet(bubble) || assistant()?.stopped || assistant()?.deliveries?.length))}>
            <div class="message-time" classList={{ "feed-reply-foot": direct() && bubble.footer, "feed-narration-time": direct() && !bubble.footer }}>
              <Show when={bubble.footer && timedAssistant()}>{(message) => <>
                <Show when={message().stopped}>
                  <span class="feed-stopped">Stopped</span>
                  <Show when={replyTime() !== undefined}><span aria-hidden="true">·</span></Show>
                </Show>
                <For each={message().deliveries}>{(delivery) => <span class="feed-surface-label">
                  <SurfaceLogo surface={delivery.surface} decorative />
                  {channelSurface(delivery.surface)?.name ?? delivery.surface} · {delivery.state}
                </span>}</For>
                <Time />
                <Show when={direct() && !quiet(bubble) && message().text && settled()}>
                  <span class="feed-reply-actions">
                    <ReplyButtons message={message()} />
                  </span>
                </Show>
              </>}</Show>
              <Show when={!bubble.footer || !timedAssistant()}><Time /></Show>
            </div>
          </Show>
        </div>;
      };
      const Day = () => <Show when={transcript().days.get(key)}>{(day) =>
        <div class="feed-day" role="separator" aria-label={day()}>{day()}</div>
      }</Show>;
      const row = <div ref={observe} class="feed-row" data-feed-message={item()?.id} onClick={(event) => toggleActions(key, event)}
        classList={{ "direct-feed-row": direct(), "feed-user-row": direct() && !!user() && !user()!.agent && !user()!.trigger, "feed-flash": !!item() && props.flashing === item()?.id, "feed-row-actions-open": actionsOpen() === key }}>
        <Show when={direct()}><Day /></Show>
        <Show when={user()}>
          {(message) => {
            const images = createUserImages(() => message().attachments, () => message().text, props.showAttachmentCards);
            const origin = () => message().surface !== "web" ? message().surface : undefined;
            const originBrand = () => channelSurface(origin());
            const originName = () => originBrand()?.name ?? origin();
            /** Set when an agent passed the message on. */
            const passed = () => {
              const current = message();
              return direct() && current.agent ? { ...current, agent: current.agent } : undefined;
            };
            /** Set when a trigger sent the message. A room has none. */
            const woke = () => {
              const current = message();
              return direct() && current.trigger ? { ...current, trigger: current.trigger } : undefined;
            };
            return <Show when={woke()} fallback={<>
              <Show when={direct() && channelSurface(message().surface)}>{(source) => <div class="feed-user-source">
                <SurfaceLogo surface={message().surface} /><span>via {source().name} · DM</span>
              </div>}</Show>
              <Show when={passed()} fallback={<>
                <Show when={!props.userContent}><UserImageThumbnails images={images.thumbs()} onError={images.fail} resolveUrl={props.resolveUserAttachmentUrl} /></Show>
                <div class="message user no-anim" classList={{ "image-only": !props.userContent && images.thumbs().length > 0 && !images.text() }}>
                  <Show when={!direct()}>
                    <div class="message-time">
                      <Show when={props.userAvatar} fallback={<>
                        {message().sender}{originName() ? ` · ${originName()}` : ""} · <FeedTime timestamp={message().timestamp} />
                        <SubmissionLabel mode={message().inTurn} agentName={props.agentName}
                          live={message().inTurn === "steer" && running() && message().id === lastUserId()} />
                      </>}>{(avatar) => <>
                        {avatar()(message())}
                        <strong class="feed-sender">{message().sender}</strong>
                        <Show when={props.isViewer?.(message())}><span class="feed-sender-tag">(you)</span></Show>
                        <Show when={originName()}>{(name) => <span class="feed-sender-tag" classList={{ "feed-surface-label": !!originBrand() }}>
                          <Show when={originBrand()}><SurfaceLogo surface={origin()} decorative /></Show>
                          {name()}
                        </span>}</Show>
                        <FeedTime timestamp={message().timestamp} />
                      </>}</Show>
                    </div>
                  </Show>
                  <Show when={props.userContent || images.text()}>
                    {props.userContent ? <div class="content">{props.userContent(message, { ...images, resolveUrl: props.resolveUserAttachmentUrl })}</div> : <UserText text={images.text()} mentions={direct() ? props.mentionAgents : undefined} />}
                  </Show>
                </div>
              </>}>
                {(current) => <AgentMessage message={current()} gateway={props.gateway}
                  time={<FeedTime timestamp={current().timestamp} />} />}
              </Show>
              <Show when={direct() && message().inTurn}>
                <div class="feed-user-submission">
                  <SubmissionLabel mode={message().inTurn} agentName={props.agentName} standalone
                    live={message().inTurn === "steer" && running() && message().id === lastUserId()} />
                </div>
              </Show>
              <Show when={direct() || props.showUserActions}>
                <div class="feed-user-actions" role={direct() ? undefined : "group"}
                  aria-label={direct() ? undefined : "Message actions"}>
                  <Show when={direct() && !passed()}><FeedTime timestamp={message().timestamp} sender={message().sender} /></Show>
                  <Show when={props.showUserActions}>
                    <CopyButton label="Copy message" copy={() => writeReplyClipboard(formatReplyClipboard([message().text]))} />
                    <StartThreadButton id={message().id} />
                  </Show>
                </div>
              </Show>
              {props.threadLink?.(message().id)}
            </>}>
              {(current) => <>
                <TriggerLine item={current()} />
                {props.threadLink?.(current().id)}
              </>}
            </Show>;
          }}
        </Show>
        <Show when={key.startsWith("answer:")}>
          <Show when={assistantSender()}>{(name) =>
            <div class="room-assistant-attribution">
              {props.assistantAvatar?.(assistant()!)}
              <strong class="feed-sender">{name()}</strong><span class="feed-sender-tag">agent</span>
              <FeedTime timestamp={assistant()!.timestamp} />
            </div>
          }</Show>
          <Show when={direct() && props.head}>{(head) => <ReplyHeadRow head={head()} />}</Show>
          <Show when={repliesTo()}>{(request) =>
            <button type="button" class="feed-reply-to" onClick={() => props.onShowRequest?.(request().id)}>
              <Icon name="corner-up-left" aria-hidden="true" />
              <span>Reply to</span>{" "}<b>{request().text.trim().split("\n", 1)[0]}</b>
            </button>
          }</Show>
          <Show when={orderedAnswer()?.parts} fallback={<>
            <FeedActivity {...props} live={flatLive()} running={isRunning()} detail={detail()} settled={settledDetail()}
              disclosures={disclosures} pendingLabel={activity()?.activity} stopped={assistant()?.stopped}
              failedWithoutReply={failedWithoutReply()} timestamp={assistant()?.timestamp ?? timestamp} waiting={!!activity() && !text() && !assistant()?.toolCallCount} />
            <Show when={!!text() && hasWorkerRows(props.subagents, detail()?.toolCalls.map(feedToolStep) ?? flatLive()?.toolCalls.map(feedToolStep) ?? []) && props.head}>
              {(head) => <ReplyHeadRow head={head()} />}
            </Show>
            <Show when={!orderedAnswer() && joined().head}>
              <AnswerMessage text={joined().head} footer={false} />
            </Show>
            <Show when={settled() && !detail() && (assistant()?.toolCallCount || assistant()?.hasTrace)}>
              <ActivityPlaceholder stopped={assistant()?.stopped} />
            </Show>
            <Show when={text() || assistant()?.stopped || assistant()?.deliveries?.length || plan() || asked().length}>
              <AnswerMessage text={joined().tail} timestamp={timedAssistant()?.timestamp} footer streaming={isRunning()}
                textPart={joined().head ? 1 : 0} />
            </Show>
          </>}>{(parts) =>
            <FeedAnswerParts {...props} parts={parts()} timestamp={assistant()?.timestamp ?? timestamp} running={isRunning()}
              disclosures={disclosures} pendingLabel={activity()?.activity} stopped={assistant()?.stopped}
              failedWithoutReply={failedWithoutReply()}
              renderText={(part, last, ordinal) => <AnswerMessage text={part().text} timestamp={part().timestamp} footer={last()}
                textPart={ordinal()}
                streaming={isRunning() && last() && (!!activity()?.parts || part().text === activity()?.text) && part().timestamp === undefined} />}
              renderFooter={() => <Show when={assistant()?.stopped || assistant()?.deliveries?.length || plan() || asked().length}><AnswerMessage footer /></Show>} />
          }</Show>
        </Show>
        <Show when={props.roomReplyFiles && settledDetail()}>{(detail) => props.roomReplyFiles?.(detail())}</Show>
        <Show when={!direct() && settled() && !silent() && !!assistant()?.text && assistant()}>{(message) =>
          <div class="feed-reply-actions" role="group" aria-label="Message actions"><ReplyButtons message={message()} /></div>
        }</Show>
        <Show when={key.startsWith("answer:") && assistant() && !isRunning()}>{props.threadLink?.(assistant()!.id)}</Show>
        <Show when={seam()}>{(marker) => <MemoryRefreshed seam={marker()} />}</Show>
        <Show when={event()}>
          {(current) => <FeedEventRow agentId={props.agentId} item={current()} agentRuns={props.agentRuns}
            onReopenThread={props.onReopenThread} reopenable={props.reopenable} busy={props.threadActionBusy} workers={props.workers}
            subagents={props.subagents} />}
        </Show>
        <Show when={failure()}>
          {(notice) => <Show when={notice().page !== "providers"} fallback={<LoginFailureRow text={notice().text} subscription={notice().subscription} providersLink={props.providersLink} />}>
            <div class="message assistant system-message no-anim" role="status"
              classList={{ "tool-interrupted": notice().kind === "tool_interrupted" }}>{notice().text}</div>
          </Show>}
        </Show>
      </div>;
      return <><Show when={!direct()}><Day /></Show>{row}</>;
    }}</For>
    <Show when={!props.feed.detached()}>
      <For each={props.feed.pendingSends()}>{(send, index) => <>
        <Show when={transcript().days.get(`pending:${index()}`)}>{(day) => <div class="feed-day" role="separator" aria-label={day()}>{day()}</div>}</Show>
        <Show when={direct()} fallback={
          <div class="message user no-anim">
            <UserText text={send.text} />
            <div class="message-time">
              <FeedTime timestamp={send.timestamp} />
              <Show when={!props.userAvatar}><SubmissionLabel mode={send.inTurn} agentName={props.agentName} live /></Show>
            </div>
          </div>
        }>
          <div class="feed-row direct-feed-row feed-user-row">
            <div class="message user no-anim"><UserText text={send.text} mentions={props.mentionAgents} /></div>
            <Show when={send.inTurn}><div class="feed-user-submission">
              <SubmissionLabel mode={send.inTurn} agentName={props.agentName} live standalone />
            </div></Show>
            {/* The stored row keeps this space, so the echo must not move the feed. */}
            <div class="feed-user-actions">
              <FeedTime timestamp={send.timestamp} />
              <Show when={props.showUserActions}>
                <CopyButton label="Copy message" copy={() => writeReplyClipboard(formatReplyClipboard([send.text]))} />
              </Show>
            </div>
          </div>
        </Show>
      </>}</For>
      {/* The same row as a live answer, so the first live frame takes its place without a jump. */}
      <Show when={showWorking()}>
        <div class="feed-row" classList={{ "direct-feed-row": direct() }}>
          <Show when={direct() && props.head}>{(head) => <ReplyHeadRow head={head()} />}</Show>
          <Activity steps={[]} mode={props.mode} running />
        </div>
      </Show>
    </Show>
  </>;
}
