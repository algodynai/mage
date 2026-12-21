import { expect, test } from "vitest";
import type { DashboardRow } from "../../api/dashboards";
import { dashboardSections, groupDashboards } from "./dashboardList";

const row = (slug: string, patch: Partial<DashboardRow> = {}): DashboardRow => ({
  id: `id-${slug}`, agentId: "pif", agentName: "Pif", title: slug, slug, link: `/d/${slug}`, chatHref: null,
  params: [], linksTo: [], updatedAt: null, publishedAt: null, legacy: false, isOwner: true, shared: false,
  ownerName: null, mode: "read", ...patch,
});
const local = (...parts: [number, number, number, number?, number?]) => new Date(...parts).toISOString();

test("groups dashboards newest first by update, then publish date, with undated rows last in Previous", () => {
  const now = new Date(2026, 11, 17, 18, 0); // Thursday Dec 17
  const groups = groupDashboards([
    row("october", { updatedAt: local(2026, 9, 4, 9, 0) }),
    row("undated-a"),
    row("published-only", { publishedAt: local(2026, 10, 30, 8, 0) }),
    row("today", { updatedAt: local(2026, 11, 17, 16, 10), publishedAt: local(2026, 0, 1) }),
    row("tuesday", { updatedAt: local(2026, 11, 15, 18, 2) }),
    row("dec-12", { updatedAt: local(2026, 11, 12, 10, 0) }),
    row("undated-b"),
  ], now);
  expect(groups.map((group) => [group.label, group.rows.map((item) => [item.dashboard.slug, item.time])])).toEqual([
    ["Today", [["today", "4:10 PM"]]],
    ["This week", [["tuesday", "Tue"]]],
    ["Earlier in December", [["dec-12", "Dec 12"]]],
    ["November", [["published-only", "Nov 30"]]],
    ["October", [["october", "Oct 4"]]],
    ["Previous", [["undated-a", undefined], ["undated-b", undefined]]],
  ]);
});

test("splits detail pages from top dashboards and names the top dashboards that link to them", () => {
  const sections = dashboardSections([
    row("spending", { linksTo: ["category", "other"] }),
    row("budget", { linksTo: ["category"] }),
    row("category", { params: ["category"], linksTo: ["month"] }),
    row("month", { params: ["month"] }),
    row("orphan", { params: ["id"] }),
    row("other"),
  ]);
  expect(sections.top.map((dashboard) => dashboard.slug)).toEqual(["spending", "budget", "other"]);
  expect(sections.sub.map((item) => [item.dashboard.slug, item.usedBy.map((parent) => parent.slug)])).toEqual([
    ["category", ["spending", "budget"]],
    ["month", ["spending", "budget"]],
    ["orphan", []],
  ]);
});
