import type { DashboardRow } from "../../api/dashboards";
import type { Requester } from "../../lib/requester";

export const dashboardRow = (slug: string, patch: Partial<DashboardRow> = {}): DashboardRow => ({
  id: `id-${slug}`, agentId: "pif", agentName: "Pif", title: slug, slug, link: `/d/${slug}`, chatHref: null,
  params: [], linksTo: [], updatedAt: null, publishedAt: null, legacy: false, isOwner: true, shared: false,
  ownerName: null, mode: "read", shares: [], ...patch,
});

export const localAt = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month, day, hour, minute).toISOString();

export const requesterOf = (patch: Partial<Requester> = {}): Requester => ({
  gateway: undefined, ready: true, unknown: false, multiUser: true, localClis: false, enableCronMonitoring: false,
  user: { id: "u1", name: "Thinh" }, isExtensionEnabled: () => true, retry: () => {}, isStaff: false, isSuperadmin: false,
  ...patch,
});

/** Thursday Dec 17 2026, 6 PM. */
export const dashboardsNow = new Date(2026, 11, 17, 18, 0);

export const spending = dashboardRow("spending", {
  title: "Spending by month", updatedAt: localAt(11, 17, 16, 10), linksTo: ["category"],
  shares: [{ kind: "user", id: "u2", mode: "read" }],
});
export const fixtureDashboards = [
  dashboardRow("budget", { title: "Budget vs. actual, 2026", updatedAt: localAt(11, 12, 10) }),
  dashboardRow("category", { title: "Category detail", params: ["category"], updatedAt: localAt(11, 1) }),
  dashboardRow("receipts", { title: "Receipts to file", legacy: true, isOwner: false }),
  dashboardRow("notes", { title: "Weekly notes", isOwner: false, shared: true, ownerName: "Audrey", mode: "read", updatedAt: localAt(11, 15, 18, 2) }),
  dashboardRow("cash", { title: "Cash forecast, Q1", isOwner: false, shared: false, ownerName: "Audrey", mode: "read", updatedAt: localAt(11, 15, 18, 5) }),
  spending,
];
