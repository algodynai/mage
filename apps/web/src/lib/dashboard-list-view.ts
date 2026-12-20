import { groupArtifacts } from "../components/chat/artifactLabels";
import type { DashboardRow } from "../api/dashboards";
import type { IconName } from "../components/ui/Icon";
import type { LocatedDashboard } from "./dashboard-list";

export type DashboardChip = { agentId: string; name: string; count: number; pressed: boolean };
/** One row of a group. `date` reads "Today, 9:12 AM" or "Dec 17, 8:30 AM"; it is absent when the dashboard has no date. */
export type DashboardEntry = { row: LocatedDashboard; date?: string };
export type DashboardGroup = { label: string; rows: DashboardEntry[] };

type Dated = DashboardEntry & { time?: number };

function dateText(time: number, now: Date) {
  const date = new Date(time);
  const clock = date.toLocaleString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `Today, ${clock}`;
  if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return `Yesterday, ${clock}`;
  const day = date.toLocaleString("en-US", { month: "short", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  return `${day}, ${clock}`;
}

function datedEntry(row: LocatedDashboard, now: Date): Dated {
  const time = Date.parse(row.dashboard.updatedAt ?? row.dashboard.publishedAt ?? "");
  return Number.isNaN(time) ? { row } : { row, time, date: dateText(time, now) };
}

/**
 * Turns the located rows of one view into what the page draws: newest-first date groups (the Artifacts grouping rule),
 * one chip per agent counted before the search and the pressed chips apply, and whether those filters hid every row.
 */
export function viewDashboardList(input: {
  rows: readonly LocatedDashboard[];
  search: string;
  pressed: ReadonlySet<string>;
  now: Date;
}) {
  const sorted = input.rows.map((row) => datedEntry(row, input.now)).sort((a, b) => (a.time === undefined ? 1 : 0) - (b.time === undefined ? 1 : 0) || (b.time ?? 0) - (a.time ?? 0));

  const agents = new Map<string, { name: string; count: number }>();
  for (const { row } of sorted) {
    const agent = agents.get(row.dashboard.agentId) ?? { name: row.dashboard.agentName, count: 0 };
    agent.count++;
    agents.set(row.dashboard.agentId, agent);
  }
  const chips = [...agents].map(([agentId, { name, count }]) => ({ agentId, name, count, pressed: input.pressed.has(agentId) }));
  const agentFilter = chips.some((chip) => chip.pressed);

  const query = input.search.trim().toLowerCase();
  const visible = sorted.filter(({ row }) =>
    (!agentFilter || input.pressed.has(row.dashboard.agentId))
    && (!query || [row.dashboard.title, row.dashboard.agentName].some((text) => text.toLowerCase().includes(query))));

  const strip = ({ row, date }: Dated): DashboardEntry => ({ row, date });
  const groups: DashboardGroup[] = [...groupArtifacts(visible.filter((entry) => entry.time !== undefined), (entry) => entry.time!, input.now)]
    .map(([label, rows]) => ({ label, rows: rows.map(strip) }));
  const undated = visible.filter((entry) => entry.time === undefined);
  if (undated.length) groups.push({ label: "Earlier", rows: undated.map(strip) });

  return { groups, chips, noMatch: sorted.length > 0 && visible.length === 0 };
}

/**
 * What the access column of a row says. Owners see who a dashboard is shared with: the recipients' names once the gateway
 * has returned them, a head count until then. Recipients see whether they can view or edit it. Unclaimed dashboards say nothing.
 */
export function dashboardAccess(dashboard: DashboardRow, recipients?: ReadonlyMap<string, string>): { icon: IconName; label: string } | undefined {
  if (!dashboard.isOwner) {
    if (dashboard.legacy) return;
    return dashboard.mode === "write" ? { icon: "pencil", label: "Can edit" } : { icon: "eye", label: "Can view" };
  }
  const shares = dashboard.shares ?? [];
  if (shares.some((share) => share.kind === "all")) return { icon: "globe", label: "Everyone" };
  if (!shares.length) return { icon: "lock", label: "Private" };
  const names = shares.flatMap((share) => share.kind === "user" ? recipients?.get(share.id) ?? [] : []);
  if (!names.length) return { icon: "users", label: shares.length === 1 ? "1 person" : `${shares.length} people` };
  return { icon: "users", label: names.length <= 2 ? names.join(", ") : `${names[0]} +${names.length - 1}` };
}
