import type { IconName } from "./ui/Icon";
import type { DashboardRow } from "../api/dashboards";
import { remoteDashboardPath, remoteRowTargets } from "../lib/remote-dashboard";

type RowDashboard = Pick<DashboardRow,
  "link" | "chatHref" | "title" | "params" | "legacy" | "isOwner" | "ownerName" | "mode" | "updatedAt" | "publishedAt"
> & Partial<Pick<DashboardRow, "id" | "agentId" | "shared" | "shares" | "agentName" | "pinned">>;

/** The open, chat, and copy targets of a row. A remote row uses only local routes. */
export function rowTargets(dashboard: RowDashboard, gateway: string | undefined): { open: string | undefined; chat: string | null } {
  if (gateway === undefined) return { open: dashboard.link, chat: dashboard.chatHref };
  if (!dashboard.id || !dashboard.agentId) return { open: undefined, chat: null };
  return remoteRowTargets({ id: dashboard.id, agentId: dashboard.agentId, chatHref: dashboard.chatHref }, gateway);
}

/** Local open target of a dashboard row of one gateway. */
export function dashboardOpenHref(dashboard: RowDashboard, gateway?: string): string | undefined {
  return rowTargets(dashboard, gateway).open;
}

export function dashboardViewHref(id: string, gateway?: string): string {
  return gateway === undefined ? `/dashboards/${encodeURIComponent(id)}` : remoteDashboardPath(gateway, id);
}

export function ownershipLabel(dashboard: Pick<RowDashboard, "legacy" | "isOwner" | "shared" | "ownerName">) {
  if (dashboard.isOwner) return "Owned by you";
  if (dashboard.legacy) return "Not claimed";
  const owner = dashboard.ownerName ?? "Unknown user";
  return dashboard.shared ? `Shared by ${owner}` : `Owned by ${owner}`;
}

export const DASHBOARD_DELETE_DESCRIPTION = "Its published page and history go too. Shared databases are kept. This can’t be undone.";

export const dashboardDateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type Access = { label: string; title?: string; icon: IconName };

function sharingSummary(shares: NonNullable<RowDashboard["shares"]>): Access {
  if (shares.some((share) => share.kind === "all")) return { label: "Everyone", title: "Everyone on the platform", icon: "globe" };
  if (shares.length === 0) return { label: "Private", icon: "lock" };
  return { label: shares.length === 1 ? "1 person" : `${shares.length} people`, icon: "users-round" };
}

export function accessOf(dashboard: RowDashboard): Access | undefined {
  if (dashboard.isOwner) return sharingSummary(dashboard.shares ?? []);
  if (dashboard.legacy) return undefined;
  return dashboard.mode === "write"
    ? { label: "Can edit", icon: "pen" }
    : { label: "Can view", icon: "eye" };
}
