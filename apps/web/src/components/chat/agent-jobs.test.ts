// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { canRunJob, formatNextRunSentenceTime } from "./agent-jobs";

afterEach(() => vi.useRealTimers());

describe("canRunJob", () => {
  const requester = { ready: true, unknown: false, multiUser: true, user: { id: "alice" } };

  it("allows owner and unowned jobs on a multi-user gateway", () => {
    expect(canRunJob({ ownerUserId: "alice" }, requester)).toBe(true);
    expect(canRunJob({}, requester)).toBe(true);
    expect(canRunJob({ ownerUserId: "bob" }, requester)).toBe(false);
  });

  it("allows jobs with an owner on a single-user gateway", () => {
    expect(canRunJob({ ownerUserId: "bob" }, { ...requester, multiUser: false })).toBe(true);
  });
});

it("uses a weekday through six days and a calendar date after that", () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 18, 7) });
  expect(formatNextRunSentenceTime(new Date(2026, 11, 24, 7).getTime())).toMatch(/^Thursday at 0?7:00(?: AM)?$/);
  expect(formatNextRunSentenceTime(new Date(2026, 11, 25, 7).getTime())).toMatch(/^25 Dec at 0?7:00(?: AM)?$/);
});
