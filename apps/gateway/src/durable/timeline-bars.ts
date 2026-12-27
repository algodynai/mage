import type { AgentConversationTimelineBar } from "@mage/shared";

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
