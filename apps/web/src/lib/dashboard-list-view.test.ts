import { expect, it } from "vitest";
import type { DashboardRow } from "../api/dashboards";
import type { LocatedDashboard } from "./dashboard-list";
import { viewDashboardList } from "./dashboard-list-view";

// Friday 18 Dec 2026, 10:00 local time. This week starts Monday 14 Dec.
const now = new Date(2026, 11, 18, 10, 0);
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();

function located(title: string, updatedAt: string | null, extra: Partial<DashboardRow> = {}): LocatedDashboard {
  return {
    gateway: undefined,
    dashboard: {
      id: title, title, agentId: "pif", agentName: "Pif", slug: `${title}.html`, link: `/d/${title}`, chatHref: null,
      params: [], linksTo: [], updatedAt, publishedAt: null, legacy: false, isOwner: true, shared: false,
      ownerName: null, mode: "read", ...extra,
    },
  };
}
const view = (rows: LocatedDashboard[], search = "", pressed: string[] = []) =>
  viewDashboardList({ rows, search, pressed: new Set(pressed), now });
const titles = (result: ReturnType<typeof view>) => result.groups.map((group) => [group.label, group.rows.map((entry) => entry.row.dashboard.title)]);

it("lists newest first in date groups, falling back to the published date and putting undated rows last", () => {
  const result = view([
    located("Undated", null),
    located("Nov report", at(2026, 10, 25, 17, 28)),
    located("Yesterday", at(2026, 11, 17, 16, 10)),
    located("Published only", null, { publishedAt: at(2026, 11, 18, 9, 12) }),
    located("Earlier this month", at(2026, 11, 3, 8, 0)),
    located("Last year", at(2025, 5, 1, 8, 0)),
    located("Monday", at(2026, 11, 14, 0, 30)),
  ]);
  expect(titles(result)).toEqual([
    ["Today", ["Published only"]],
    ["This week", ["Yesterday", "Monday"]],
    ["Earlier in December", ["Earlier this month"]],
    ["November", ["Nov report"]],
    ["June 2025", ["Last year"]],
    ["Earlier", ["Undated"]],
  ]);
});

it("words each row's date as Today, Yesterday, a short date, or a short date with the year, and omits it when undated", () => {
  const result = view([
    located("a", at(2026, 11, 18, 9, 12)),
    located("b", at(2026, 11, 17, 16, 10)),
    located("c", at(2026, 11, 15, 8, 30)),
    located("d", at(2025, 5, 1, 8, 5)),
    located("e", null),
  ]);
  expect(result.groups.flatMap((group) => group.rows.map((entry) => entry.date))).toEqual([
    "Today, 9:12 AM", "Yesterday, 4:10 PM", "Dec 15, 8:30 AM", "Jun 1, 2025, 8:05 AM", undefined,
  ]);
});

const mixed = () => [
  located("Spending by month", at(2026, 11, 17, 9, 0), { agentId: "pif", agentName: "Pif" }),
  located("Portfolio drift", at(2026, 11, 16, 9, 0), { agentId: "ray", agentName: "Ray" }),
  located("Quota use", at(2026, 11, 15, 9, 0), { agentId: "pif", agentName: "Pif" }),
];

it("searches the title or the agent name, ignoring case and surrounding spaces", () => {
  expect(titles(view(mixed(), "  DRIFT "))).toEqual([["This week", ["Portfolio drift"]]]);
  expect(titles(view(mixed(), "pif"))).toEqual([["This week", ["Spending by month", "Quota use"]]]);
});

it("flags no match only when rows exist but the search hides all of them", () => {
  expect(view(mixed(), "invoice")).toMatchObject({ groups: [], noMatch: true });
  expect(view([], "invoice").noMatch).toBe(false);
  expect(view(mixed()).noMatch).toBe(false);
});

it("makes one chip per agent in newest-first order, counted on the unfiltered list", () => {
  const result = view(mixed(), "drift");
  expect(result.chips).toEqual([
    { agentId: "pif", name: "Pif", count: 2, pressed: false },
    { agentId: "ray", name: "Ray", count: 1, pressed: false },
  ]);
});

it("shows the dashboards of every pressed agent together and drops a pressed agent that left the list", () => {
  const rows = [...mixed(), located("Disk", at(2026, 11, 14, 9, 0), { agentId: "iris", agentName: "Iris" })];
  const two = view(rows, "", ["ray", "iris"]);
  expect(titles(two)).toEqual([["This week", ["Portfolio drift", "Disk"]]]);
  expect(two.chips.filter((chip) => chip.pressed).map((chip) => chip.agentId)).toEqual(["ray", "iris"]);
  const gone = view(mixed(), "", ["iris"]);
  expect(gone.groups[0]?.rows).toHaveLength(3);
  expect(gone.chips.some((chip) => chip.pressed)).toBe(false);
  expect(view(mixed(), "", ["ray"]).chips.map((chip) => chip.count)).toEqual([2, 1]);
});
