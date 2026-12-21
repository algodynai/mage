import { describe, expect, it } from "vitest";
import { searchTime } from "./search-time";

const now = new Date(2026, 11, 20, 12, 0).getTime();
const ago = (ms: number) => now - ms;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("searchTime", () => {
  it("says now, minutes, hours and days under a week", () => {
    expect(searchTime(ago(20_000), now).label).toBe("now");
    expect(searchTime(ago(5 * MIN), now).label).toBe("5m");
    expect(searchTime(ago(3 * HOUR), now).label).toBe("3h");
    expect(searchTime(ago(2 * DAY), now).label).toBe("2d");
    expect(searchTime(ago(6 * DAY + 23 * HOUR), now).label).toBe("6d");
  });

  it("switches to a short date from 7 days on", () => {
    expect(searchTime(ago(7 * DAY), now).label).toBe("Dec 13");
    expect(searchTime(new Date(2026, 10, 14, 9, 30).getTime(), now).label).toBe("Nov 14");
  });

  it("adds the year when it is not the current year", () => {
    expect(searchTime(new Date(2025, 10, 14, 9, 30).getTime(), now).label).toBe("Nov 14, 2025");
  });

  it("titles the full date with a plain space before the meridiem", () => {
    expect(searchTime(new Date(2026, 11, 17, 19, 53).getTime(), now).title).toBe("December 17, 2026 at 7:53 PM");
  });
});
