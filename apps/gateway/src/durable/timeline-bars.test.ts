import { expect, it } from "vitest";
import { cutTimelineBars, type TimelineRow } from "./timeline-bars.js";

/** A live run of Pom from 0 to 100 s that waits for Gordon from 40 to 80 s. */
const row = (patch: Partial<TimelineRow> = {}): TimelineRow => ({
  from: 0, to: 100_000, live: true, turns: [{ startedAt: 0 }], steps: [],
  waits: [{ startedAt: 40_000, endedAt: 80_000, runIds: ["gordon"] }],
  run: () => ({ name: "Gordon", startedAt: 40_000, live: false, shown: true }),
  ...patch,
});
const times = (patch: Partial<TimelineRow>) => cutTimelineBars(row(patch)).map((bar) => [bar.kind, bar.startedAt, bar.endedAt]);

it("replaces a part in the middle of a wait with the offline time", () => {
  expect(times({ offline: [{ startedAt: 50_000, endedAt: 70_000 }] })).toEqual([
    ["work", 0, 40_000], ["wait", 40_000, 50_000], ["offline", 50_000, 70_000], ["wait", 70_000, 80_000], ["work", 80_000, undefined],
  ]);
});

it("replaces the end of a work bar with the offline time", () => {
  expect(times({ offline: [{ startedAt: 30_000, endedAt: 45_000 }] })).toEqual([
    ["work", 0, 30_000], ["offline", 30_000, 45_000], ["wait", 45_000, 80_000], ["work", 80_000, undefined],
  ]);
});

it("keeps an open offline time open, also in the moment that the link drops", () => {
  expect(times({ offline: [{ startedAt: 90_000 }] }).slice(-2)).toEqual([["work", 80_000, 90_000], ["offline", 90_000, undefined]]);
  expect(times({ offline: [{ startedAt: 100_000 }] }).slice(-2)).toEqual([["work", 80_000, 100_000], ["offline", 100_000, undefined]]);
});

it("ends the offline time of a stopped run where the run ends", () => {
  const stopped = { live: false, turns: [{ startedAt: 0, endedAt: 60_000 }], waits: [] };
  expect(times({ ...stopped, offline: [{ startedAt: 45_000 }] })).toEqual([["work", 0, 45_000], ["offline", 45_000, 60_000]]);
});

it("closes an offline time that ends now", () => {
  expect(times({ offline: [{ startedAt: 90_000, endedAt: 100_000 }] }).at(-1)).toEqual(["offline", 90_000, 100_000]);
});

it("shows no wait that starts while the gateway is offline", () => {
  const waits = [{ startedAt: 100_000, runIds: ["gordon"] }];
  expect(times({ waits, offline: [{ startedAt: 50_000 }] })).toEqual([["work", 0, 50_000], ["offline", 50_000, undefined]]);
  // Also when the link drops in the moment that the wait starts.
  expect(times({ waits, offline: [{ startedAt: 100_000 }] })).toEqual([["work", 0, 100_000], ["offline", 100_000, undefined]]);
});

it("does not put the label of a call on the work that starts where the call ends", () => {
  const bars = cutTimelineBars(row({
    live: false, turns: [{ startedAt: 0, endedAt: 30_000 }], waits: [{ startedAt: 0, endedAt: 20_000, runIds: [] }],
    steps: [{ startedAt: 0, endedAt: 20_000, ask: true, label: "Asking Gordon" }],
  }));
  expect(bars.map((bar) => [bar.kind, bar.label])).toEqual([["wait", undefined], ["work", undefined]]);
});

it("clips a wait to the time of its run", () => {
  const ended = { to: 100_000, live: false, turns: [{ startedAt: 10_000, endedAt: 20_000 }] };
  expect(times({ ...ended, waits: [{ startedAt: 5_000, endedAt: 25_000, runIds: [] }] })).toEqual([["wait", 10_000, 20_000]]);
});

it("drops a wait that starts after now, from a clock that differs", () => {
  const waits = [{ startedAt: 105_000, endedAt: 110_000, runIds: [] }];
  expect(times({ waits })).toEqual([["work", 0, undefined]]);
});
