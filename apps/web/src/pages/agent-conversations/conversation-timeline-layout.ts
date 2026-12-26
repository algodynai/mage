/** Pure places of the Timeline. Every x is in px from the left edge of the track. Text widths are measured by the view. */

const START_INSET = 12;
const NOW_INSET = 22;
const END_INSET = 28;
const MIN_SPAN = 10_000;
const MIN_TICK_GAP = 140;
const S = 1000, MIN = 60 * S, H = 60 * MIN;
const TICK_STEPS = [S, 2 * S, 5 * S, 10 * S, 15 * S, 30 * S, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H];

export const PERSON_LANE = 72;
export const RUN_LANE = 44;
const BAR_TOP = 11;
const BAR_BOTTOM = 33;
const DOT_BOTTOM = 47;

export type TimelineScale = ReturnType<typeof timelineScale>;

/** `end` is now while the conversation is live, else its end. */
export function timelineScale(input: { startedAt: number; end: number; live: boolean; width: number }) {
  const span = Math.max(input.end - input.startedAt, MIN_SPAN);
  const length = Math.max(input.width - START_INSET - (input.live ? NOW_INSET : END_INSET), 1);
  return {
    ...input,
    span,
    length,
    x: (time: number) => START_INSET + (time - input.startedAt) / span * length,
  };
}

function tickText(offset: number): string {
  if (!offset) return "0";
  const hours = Math.floor(offset / H), minutes = Math.floor(offset % H / MIN), seconds = Math.floor(offset % MIN / S);
  return [hours && `${hours} h`, minutes && `${minutes} min`, seconds && `${seconds} s`].filter(Boolean).join(" ");
}

export function timelineTicks(scale: TimelineScale): { offset: number; x: number; text?: string }[] {
  const step = TICK_STEPS.find((value) => value / scale.span * scale.length >= MIN_TICK_GAP) ?? TICK_STEPS.at(-1)!;
  const ticks = [];
  for (let offset = 0; ; offset += step) {
    const x = scale.x(scale.startedAt + offset);
    if (x > scale.width) return ticks;
    const nearNow = scale.live && Math.abs(scale.x(scale.end) - x) < 40;
    ticks.push({ offset, x, text: nearNow ? undefined : tickText(offset) });
  }
}

export type Box = { left: number; width: number };

export function barBox(scale: TimelineScale, from: number, to: number): Box {
  const left = scale.x(from);
  return { left, width: Math.max(scale.x(to) - left, 3) };
}

export type WordsPlace = { place: "inside" | "after"; text: string } | { place: "hidden" };

/** `words` is the full text first, then its short forms. No text is ever cut. */
export function placeBarWords(input: {
  box: Box; words: { text: string; width: number }[]; last: boolean; glyph: boolean; trackWidth: number;
}): WordsPlace {
  const inside = input.words.find((word) => word.width + 16 <= input.box.width);
  if (inside) return { place: "inside", text: inside.text };
  const start = input.box.left + input.box.width + (input.glyph ? 22 : 0) + 6;
  const after = input.last ? input.words.at(-1) : undefined;
  return after && start + after.width <= input.trackWidth ? { place: "after", text: after.text } : { place: "hidden" };
}

/** The words above the dots of the person, in order of priority. */
export function personWords(events: { x: number; width: number }[], trackWidth: number): { left: boolean; hidden: boolean }[] {
  const taken: [number, number][] = [];
  return events.map(({ x, width }) => {
    const left = x > trackWidth * 0.6;
    const from = left ? x + 2 - width : x - 2, to = from + width;
    const hidden = from < 0 || to > trackWidth || taken.some(([a, b]) => from < b + 4 && to + 4 > a);
    if (!hidden) taken.push([from, to]);
    return { left, hidden };
  });
}

/** The middle of the longest part between the points, when a text of `textWidth` fits there. */
export function quietCenter(points: number[], textWidth: number): number | undefined {
  const sorted = [...points].sort((a, b) => a - b);
  let best: [number, number] = [0, 0];
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index]! - sorted[index - 1]! > best[1] - best[0]) best = [sorted[index - 1]!, sorted[index]!];
  }
  return best[1] - best[0] >= textWidth + 16 ? (best[0] + best[1]) / 2 : undefined;
}

export type TimelineArrow = {
  key: string;
  kind: "run" | "aside" | "report";
  direction: "down" | "up";
  at: number;
  top: number;
  height: number;
};

/** `rows` are in lane order, the first agent first. */
export function timelineArrows(input: {
  rows: { id: string; parent?: string; startedAt: number; endedAt?: number; status: string }[];
  startedAt: number;
  endedAt?: number;
  asides: { startedAt: number; endedAt?: number }[];
  /** The report reached the person. */
  report: boolean;
}): TimelineArrow[] {
  const laneTop = (index: number) => PERSON_LANE + index * RUN_LANE;
  const lane = new Map(input.rows.map((row, index) => [row.id, index]));
  const arrows: TimelineArrow[] = [];
  const add = (key: string, kind: TimelineArrow["kind"], direction: TimelineArrow["direction"], at: number, top: number, bottom: number) =>
    arrows.push({ key, kind, direction, at, top, height: bottom - top });
  const firstBar = laneTop(0) + BAR_TOP;
  add("ask", "run", "down", input.startedAt, DOT_BOTTOM, firstBar);
  input.rows.forEach((row, index) => {
    const parent = row.parent === undefined ? undefined : lane.get(row.parent);
    if (parent === undefined) return;
    const top = laneTop(parent) + BAR_BOTTOM, bottom = laneTop(index) + BAR_TOP;
    add(`${row.id}:down`, "run", "down", row.startedAt, top, bottom);
    if (row.endedAt !== undefined && (row.status === "done" || row.status === "failed")) add(`${row.id}:up`, "run", "up", row.endedAt, top, bottom);
  });
  for (const aside of input.asides) {
    add(`aside:${aside.startedAt}:down`, "aside", "down", aside.startedAt, DOT_BOTTOM, firstBar);
    if (aside.endedAt !== undefined) add(`aside:${aside.startedAt}:up`, "aside", "up", aside.endedAt, DOT_BOTTOM, firstBar);
  }
  if (input.report && input.endedAt !== undefined) add("report", "report", "up", input.endedAt, DOT_BOTTOM, firstBar);
  return arrows;
}
