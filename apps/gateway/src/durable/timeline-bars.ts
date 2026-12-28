import type { AgentConversationTimelineBar, RoomRunTrace } from "@mage/shared";
import type { AgentRunGroup, AgentRunRecord, AgentRunStatus, ChatTurn } from "./agent-runs.js";

/** A CLI agent waits in pieces. A wait that starts this much before its run is a wait for the start. */
const BEFORE_START_MS = 3_000;

export type TimelineSpan = { startedAt: number; endedAt?: number };
export type TimelineWait = TimelineSpan & { runIds: string[]; chatFree?: true };
export type TimelineStep = TimelineSpan & { label: string; ask: boolean };
/** `shown`: the viewer can see the run. */
export type TimelineAwaitedRun = { name: string; startedAt: number; live: boolean; shown: boolean };

export type TimelineRow = {
  /** The time of the conversation. Each bar is clipped to it. */
  from: number;
  to: number;
  /** The row still runs at `to`. */
  live: boolean;
  /** The times in which the agent of the row works or waits in a turn. */
  turns: TimelineSpan[];
  waits: TimelineWait[];
  steps: TimelineStep[];
  liveLabel?: string;
  /** The times in which the gateway of the run was offline. They replace work and waits. Open: no `endedAt`. */
  offline?: TimelineSpan[];
  run: (runId: string) => TimelineAwaitedRun | undefined;
};

type Piece = { startedAt: number; endedAt: number; runIds: string[]; chatFree?: true };

function joinWaits(row: TimelineRow): Piece[] {
  // The time of the row, inside the time of the conversation.
  const from = Math.max(row.from, Math.min(...row.turns.map((turn) => turn.startedAt)));
  const to = Math.min(row.to, Math.max(...row.turns.map((turn) => turn.endedAt ?? row.to)));
  const sorted = row.waits.map((wait) => ({ ...wait, startedAt: Math.max(from, wait.startedAt), endedAt: Math.min(to, wait.endedAt ?? row.to) }))
    .filter((wait) => wait.endedAt > wait.startedAt || (row.live && wait.startedAt === row.to && wait.endedAt === row.to)).sort((a, b) => a.startedAt - b.startedAt);
  const joined: Piece[] = [];
  for (const wait of sorted) {
    const last = joined.at(-1);
    const overlaps = !!last && wait.startedAt < last.endedAt;
    // Only ask_agent calls lie between two waits for the same runs.
    const repeats = !!last && !wait.chatFree && !last.chatFree &&
      [...new Set(wait.runIds)].sort().join() === [...last.runIds].sort().join() &&
      !row.steps.some((step) => !step.ask && step.startedAt < wait.startedAt && (step.endedAt ?? row.to) > last.endedAt);
    if (last && (overlaps || repeats)) {
      last.endedAt = Math.max(last.endedAt, wait.endedAt);
      last.runIds = [...new Set([...last.runIds, ...wait.runIds])];
      if (!wait.chatFree) delete last.chatFree;
    } else joined.push({ ...wait, runIds: [...new Set(wait.runIds)] });
  }
  return joined;
}

/** The label of the tool step with the longest time in the span. An ask_agent step counts only alone. */
function longestLabel(steps: TimelineStep[], from: number, to: number): string | undefined {
  // A call that ends where the span starts is not inside it. A step without a duration counts where it is.
  const inSpan = steps.map((step) => {
    const end = step.endedAt ?? to;
    return { step, time: Math.min(to, end) - Math.max(from, step.startedAt), instant: end === step.startedAt };
  }).filter(({ step, time, instant }) => time > 0 || (instant && step.startedAt >= from && step.startedAt < to));
  const tools = inSpan.filter(({ step }) => !step.ask);
  return (tools.length ? tools : inSpan).sort((a, b) => b.time - a.time)[0]?.step.label;
}

/** `closed`: it ended, also when its end is `to`. */
type Bar = AgentConversationTimelineBar & { endedAt: number; closed?: true };

function cutOffline(row: TimelineRow, bars: Bar[]): Bar[] {
  for (const period of row.offline ?? []) {
    for (const turn of row.turns) {
      const startedAt = Math.max(row.from, turn.startedAt, period.startedAt);
      const endedAt = Math.min(row.to, turn.endedAt ?? row.to, period.endedAt ?? row.to);
      const open = row.live && period.endedAt === undefined && endedAt === row.to;
      // An open time that starts now has no length yet, but it is the last bar of the row.
      if (endedAt <= startedAt && !(open && startedAt === row.to)) continue;
      // An open time also hides a wait that starts now.
      const until = open ? Infinity : endedAt;
      bars = bars.flatMap((bar) => (bar.endedAt <= startedAt && bar.startedAt < startedAt) || bar.startedAt >= until ? [bar] : [
        ...(bar.startedAt < startedAt ? [{ ...bar, endedAt: startedAt }] : []),
        ...(bar.endedAt > endedAt ? [{ ...bar, startedAt: endedAt }] : []),
      ]);
      bars.push({ kind: "offline", startedAt, endedAt, ...(period.endedAt !== undefined && { closed: true as const }) });
    }
  }
  return bars;
}

/** Cuts the time of one row into work, wait and offline bars, oldest first and without overlap. */
export function cutTimelineBars(row: TimelineRow): AgentConversationTimelineBar[] {
  const waits = joinWaits(row);
  const bars: Bar[] = [];
  for (const turn of row.turns) {
    let cursor = Math.max(row.from, turn.startedAt);
    const end = Math.min(row.to, turn.endedAt ?? row.to);
    for (const wait of waits) {
      if (wait.endedAt <= cursor || wait.startedAt >= end) continue;
      if (wait.startedAt > cursor) bars.push({ kind: "work", startedAt: cursor, endedAt: wait.startedAt });
      cursor = wait.endedAt;
    }
    if (end > cursor) bars.push({ kind: "work", startedAt: cursor, endedAt: end });
  }
  for (const wait of waits) {
    const open = row.live && wait.endedAt >= row.to;
    const named = wait.runIds.flatMap((runId) => {
      const run = row.run(runId);
      return run?.shown && (!open || run.live) ? [{ runId, name: run.name }] : [];
    });
    const bar = (startedAt: number, endedAt: number) => ({
      kind: "wait" as const, startedAt, endedAt, ...(named.length && { runs: named }), ...(wait.chatFree && { chatFree: true as const }),
    });
    const only = wait.runIds.length === 1 ? row.run(wait.runIds[0]!) : undefined;
    if (only && only.startedAt - wait.startedAt > BEFORE_START_MS) {
      const start = Math.min(wait.endedAt, only.startedAt);
      bars.push({ ...bar(wait.startedAt, start), beforeStart: true });
      if (wait.endedAt > start) bars.push(bar(start, wait.endedAt));
    } else bars.push(bar(wait.startedAt, wait.endedAt));
  }
  const all = cutOffline(row, bars).sort((a, b) => a.startedAt - b.startedAt);
  return all.map((bar, index): AgentConversationTimelineBar => {
    const running = row.live && index === all.length - 1 && bar.endedAt >= row.to && !bar.closed;
    const label = bar.kind !== "work" ? undefined : running ? row.liveLabel : longestLabel(row.steps, bar.startedAt, bar.endedAt);
    const { endedAt, ...open } = bar;
    delete open.closed;
    return { ...open, ...(!running && { endedAt }), ...(label && { label }) };
  });
}

export function isLive(run: { status: AgentRunStatus }): boolean {
  return run.status === "working" || run.status === "waiting";
}

/** The settled steps, then the live one. */
export function allItems<T, L>({ items, live }: { items: T[]; live?: L | null }): (T | L)[] {
  return live ? [...items, live] : items;
}

/** The row of an agent whose work and waits were not recorded. */
export function unknownBars(from: number, to: number, startedAt: number, endedAt: number, running: boolean): AgentConversationTimelineBar[] {
  return [{ kind: "unknown", startedAt: Math.max(from, startedAt), ...(!running && { endedAt: Math.min(to, endedAt) }) }];
}

/** The run that an `ask_agent` call waits for in its turn. Undefined: the call does not wait. */
function syncWaitRunId(call: ChatTurn["items"][number]["toolCalls"][number], started: Map<string, string>): string | undefined {
  if (!call.name.endsWith("ask_agent")) return;
  const args = call.arguments as { action?: string; mode?: string; wait?: boolean; runId?: string } | undefined;
  const waits = args?.action === "status" ? args.wait === true
    : (args?.action === "start" || args?.action === "resume") && args.mode !== "async";
  if (!waits) return;
  try {
    return started.get(call.id) ?? (JSON.parse(call.result?.text ?? "") as { runId?: string } | null)?.runId ?? args?.runId;
  } catch {
    return args?.runId;
  }
}

/**
 * The turns and waits of the first agent of a chat. The gateway stores no run for it, so they come from the turns of
 * the chat and from the runs that it asked for itself.
 */
export function firstAgentTimes(turns: ChatTurn[], rootRuns: AgentRunRecord[], groups: AgentRunGroup[], background: boolean):
  { turns: TimelineSpan[]; waits: TimelineWait[] } {
  const started = new Map(rootRuns.map((run) => [run.toolCallId, run.id]));
  const calls = turns.map((turn) => allItems(turn).flatMap((item) => item.toolCalls));
  const spans = turns.map((turn) => ({ startedAt: turn.startedAt, endedAt: turn.state === "live" ? undefined : turn.endedAt ?? turn.startedAt }));
  const waits: TimelineWait[] = calls.flatMap((turnCalls, index) => turnCalls.flatMap((call) => {
    const runId = syncWaitRunId(call, started);
    const startedAt = call.startedAt;
    return runId === undefined || startedAt === undefined ? [] : [{ startedAt, endedAt: call.endedAt ?? spans[index]!.endedAt, runIds: [runId] }];
  }));
  // The turn that took the reports of each group of the first agent.
  const delivery = new Map(groups.filter((group) => !group.parentRunId).map((group) => {
    const index = turns.findIndex((turn) => turn.requestId.replace(/:main$/, "").endsWith("agent-report:" + group.turnKey));
    return [group.turnKey, index < 0 ? turns.length : index];
  }));
  // The turn that made each call. A request gets its start time at the OK, which can be after that turn ended.
  const calledIn = new Map(calls.flatMap((turnCalls, index) => turnCalls.map((call) => [call.id, index] as const)));
  // Between two turns, and after the last one, the first agent waits for the runs that it handed off.
  const gaps = spans.flatMap((span, index) => {
    const startedAt = span.endedAt;
    if (startedAt === undefined) return [];
    const runIds = rootRuns.filter((run) => !run.collected && (calledIn.get(run.toolCallId) ?? (run.startedAt <= startedAt ? index : turns.length)) <= index && (delivery.get(run.turnKey!) ?? -1) > index)
      .map((run) => run.id);
    return runIds.length ? [{ startedAt, endedAt: spans[index + 1]?.startedAt, runIds, ...(!background && { chatFree: true as const }) }] : [];
  });
  return { turns: [...spans, ...gaps].sort((a, b) => a.startedAt - b.startedAt), waits: [...waits, ...gaps] };
}

/**
 * The waits and the end of the first agent of a room. `runs` are the runs of the conversation. `endedAt` is absent
 * while the agent runs, and when no record holds the time.
 */
export function roomFirstTimes(first: Pick<RoomRunTrace, "items"> & { status: AgentRunStatus; stoppedByLabel?: string },
  runs: AgentRunRecord[]): { running: boolean; waits: TimelineWait[]; endedAt?: number } {
  const waits = first.items.flatMap((item): TimelineWait[] => {
    const asked = runs.filter((run) => run.parentRunId === null && run.messageId === item.id);
    if (!asked.length || item.timestamp === undefined) return [];
    const endedAt = asked.some(isLive) ? undefined : Math.max(...asked.map((run) => run.endedAt ?? run.startedAt));
    return [{ startedAt: item.timestamp, endedAt, runIds: asked.map((run) => run.id) }];
  });
  const running = first.status === "working" || first.status === "waiting";
  let endedAt = running ? undefined : first.items.at(-1)?.timestamp;
  // A stopped agent can have the asking message as its last one. The runs that stopped with it have the time of the stop.
  if (endedAt !== undefined && waits.some((wait) => wait.endedAt! > endedAt!)) {
    const stops = first.status !== "stopped" ? [] : runs.filter((run) => run.parentRunId === null && run.status === "stopped" &&
      run.stoppedByLabel === first.stoppedByLabel).flatMap((run) => run.endedAt ?? []);
    // A stop before the last wait ended is another stop, not the stop of the first agent.
    const lastWait = Math.max(...waits.map((wait) => wait.endedAt ?? 0));
    const stoppedAt = Math.max(0, ...stops);
    endedAt = stoppedAt >= lastWait ? stoppedAt : undefined;
  }
  return { running, waits, endedAt };
}
