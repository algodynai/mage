import type { AgentDashboard } from "../../api/agents";
import { artifactDate, groupArtifacts } from "./artifactLabels";

/** Splits dashboards into top pages and detail pages (those that need URL values), with the top pages that reach each detail page. */
export function dashboardSections(dashboards: AgentDashboard[]) {
  const bySlug = new Map(dashboards.map((dashboard) => [dashboard.slug, dashboard]));
  const top = dashboards.filter((dashboard) => dashboard.params.length === 0);
  const usedBy = new Map<string, AgentDashboard[]>();
  for (const root of top) {
    const seen = new Set<string>();
    const visit = (dashboard: AgentDashboard) => {
      for (const slug of dashboard.linksTo) {
        const child = bySlug.get(slug);
        if (!child?.params.length || seen.has(slug)) continue;
        seen.add(slug);
        usedBy.set(slug, [...(usedBy.get(slug) ?? []), root]);
        visit(child);
      }
    };
    visit(root);
  }
  const sub = dashboards.filter((dashboard) => dashboard.params.length > 0)
    .map((dashboard) => ({ dashboard, usedBy: usedBy.get(dashboard.slug) ?? [] }));
  return { top, sub };
}

const dashboardTime = (dashboard: AgentDashboard) => {
  const time = Date.parse(dashboard.updatedAt ?? dashboard.publishedAt ?? "");
  return Number.isNaN(time) ? undefined : time;
};

/** Newest first by `updatedAt ?? publishedAt`, grouped like Files. Undated rows end in "Previous" with no date. */
export function groupDashboards(dashboards: readonly AgentDashboard[], now: Date) {
  const dated = dashboards.flatMap((dashboard) => {
    const time = dashboardTime(dashboard);
    return time === undefined ? [] : [{ dashboard, time }];
  }).sort((a, b) => b.time - a.time);
  const groups = [...groupArtifacts(dated, (item) => item.time, now)].map(([label, items]) => ({
    label,
    rows: items.map(({ dashboard, time }) => ({ dashboard, time: artifactDate(time, now).row as string | undefined })),
  }));
  const undated = dashboards.filter((dashboard) => dashboardTime(dashboard) === undefined);
  if (undated.length) groups.push({ label: "Previous", rows: undated.map((dashboard) => ({ dashboard, time: undefined })) });
  return groups;
}
