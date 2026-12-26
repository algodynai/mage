import { describe, expect, it } from "vitest";
import { barBox, personWords, placeBarWords, quietCenter, timelineArrows, timelineScale, timelineTicks } from "./conversation-timeline-layout";

const S = 1000, MIN = 60 * S, H = 60 * MIN;
const ended = (span: number, width = 712) => timelineScale({ startedAt: 0, end: span, live: false, width });

describe("timeline scale", () => {
  it("puts 0 at 12 px, the end at 28 px from the right and now at 22 px from it", () => {
    expect(ended(100 * S).x(0)).toBe(12);
    expect(ended(100 * S).x(100 * S)).toBe(684);
    expect(timelineScale({ startedAt: 0, end: 100 * S, live: true, width: 712 }).x(100 * S)).toBe(690);
  });
  it("covers at least 10 s", () => {
    expect(ended(2 * S).x(10 * S)).toBe(684);
  });
  // The track is 712 px, so the time takes 672 px.
  it.each([
    [10 * S, ["0", "5 s", "10 s"]],
    [100 * S, ["0", "30 s", "1 min", "1 min 30 s"]],
    [18 * MIN, ["0", "5 min", "10 min", "15 min"]],
    [8 * MIN, ["0", "2 min", "4 min", "6 min", "8 min"]],
    [5 * H, ["0", "2 h", "4 h"]],
    [6 * H, ["0", "2 h", "4 h", "6 h"]],
    [3 * H, ["0", "1 h", "2 h", "3 h"]],
    [24 * H, ["0", "6 h", "12 h", "18 h", "24 h"]],
  ])("ticks for a span of %i ms", (span, texts) => {
    expect(timelineTicks(ended(span)).map((tick) => tick.text)).toEqual(texts);
  });
  it("writes hours with minutes", () => {
    expect(timelineTicks(ended(5 * H, 2000)).map((tick) => tick.text).slice(0, 3)).toEqual(["0", "30 min", "1 h"]);
    expect(timelineTicks(ended(5 * H, 2000)).map((tick) => tick.text)[3]).toBe("1 h 30 min");
  });
  it("writes no tick text within 40 px of now", () => {
    const scale = timelineScale({ startedAt: 0, end: 10 * MIN + 5 * S, live: true, width: 712 });
    expect(timelineTicks(scale).at(-1)).toMatchObject({ text: undefined });
  });
});

describe("bars and words", () => {
  it("draws a bar at least 3 px wide", () => {
    expect(barBox(ended(H), 0, 1)).toEqual({ left: 12, width: 3 });
  });
  const words = [{ text: "long", width: 200 }, { text: "short", width: 50 }];
  it.each([
    ["inside with 8 px on each side", { left: 0, width: 216 }, words, false, { place: "inside", text: "long" }],
    ["the short form inside", { left: 0, width: 66 }, words, false, { place: "inside", text: "short" }],
    ["hidden when another bar follows", { left: 0, width: 65 }, words, false, { place: "hidden" }],
    ["after the last bar", { left: 0, width: 20 }, words, true, { place: "after", text: "short" }],
    ["hidden when they pass the right edge", { left: 640, width: 20 }, words, true, { place: "hidden" }],
  ])("%s", (_name, box, list, last, expected) => {
    expect(placeBarWords({ box, words: list, last, glyph: false, trackWidth: 712 })).toEqual(expected);
  });
  it("leaves room for a status glyph", () => {
    const place = (glyph: boolean) => placeBarWords({ box: { left: 620, width: 20 }, words: [{ text: "a", width: 60 }], last: true, glyph, trackWidth: 712 }).place;
    expect([place(false), place(true)]).toEqual(["after", "hidden"]);
  });
});

describe("the lane of the person", () => {
  it("writes to the left after 60% and hides words that touch earlier ones", () => {
    expect(personWords([{ x: 12, width: 60 }, { x: 684, width: 90 }, { x: 40, width: 100 }, { x: 300, width: 100 }], 712))
      .toEqual([{ left: false, hidden: false }, { left: true, hidden: false }, { left: false, hidden: true }, { left: false, hidden: false }]);
  });
  it("centers the text in the longest free part, or leaves it out", () => {
    expect(quietCenter([12, 112, 684], 200)).toBe(398);
    expect(quietCenter([12, 112], 200)).toBeUndefined();
  });
});

describe("arrows", () => {
  const rows = [
    { id: "first", parent: undefined, startedAt: 0, endedAt: 100 * S, status: "done" as const },
    { id: "a", parent: "first", startedAt: 10 * S, endedAt: 50 * S, status: "failed" as const },
    { id: "b", parent: "a", startedAt: 20 * S, endedAt: 30 * S, status: "stopped" as const },
  ];
  it("goes down at each start, up for done and failed, and from and to the person", () => {
    const arrows = timelineArrows({ rows, startedAt: 0, endedAt: 100 * S, asides: [{ startedAt: 60 * S, endedAt: 70 * S }], report: true });
    expect(arrows.map((arrow) => [arrow.kind, arrow.direction, arrow.at / S, arrow.top, arrow.height])).toEqual([
      ["run", "down", 0, 47, 36],
      ["run", "down", 10, 105, 22],
      ["run", "up", 50, 105, 22],
      ["run", "down", 20, 149, 22],
      ["aside", "down", 60, 47, 36],
      ["aside", "up", 70, 47, 36],
      ["report", "up", 100, 47, 36],
    ]);
  });
});
