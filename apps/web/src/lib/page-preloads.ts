import type { RoutePreloadFunc, RoutePreloadFuncArgs } from "@solidjs/router";
import type { GatewayName } from "../api/gateway";
import { prefetch, type CachedQuery } from "./cached-read";
import { capabilities } from "./capabilities";
import { decodeRouteParam } from "./path";
import { isSuperadmin } from "./roles";
import { adminGatewayFromSearch } from "./gateway-choice";

type Queries = CachedQuery<unknown>[];
type Preload = RoutePreloadFunc<void>;
type PageReads = typeof import("./page-reads");

/** Reads the data of a page while the pointer or the focus is on its link. The page itself reads on a navigation. */
const onIntent = (queries: (reads: PageReads, args: RoutePreloadFuncArgs) => Queries): Preload => (args) => {
  if (args.intent !== "preload") return;
  void import("./page-reads").then((reads) => {
    for (const query of queries(reads, args)) prefetch(query);
  }).catch(() => undefined);
};
const param = (value: string | undefined) => value === undefined ? undefined : decodeRouteParam(value);

export const preloadAgents = onIntent((reads) => [reads.agentsQuery(), reads.mainAgentQuery()]);
export const preloadDashboards: Preload = (args) => {
  if (args.intent !== "preload") return;
  const gateway = param(args.params.gateway);
  void import("./dashboard-list").then(({ dashboardsQuery }) => {
    prefetch(dashboardsQuery(gateway));
  }).catch(() => undefined);
};
export const preloadRoom = onIntent((reads, { params }) => [reads.roomQuery({ id: decodeRouteParam(params.roomId!), gateway: param(params.gateway) })]);
export const preloadArchive = onIntent((reads) => [reads.archivedSessionsQuery()]);
export const preloadProject = onIntent((reads, { params }) => {
  const id = params.id!;
  return [reads.projectQuery(id), reads.projectFilesQuery(id), reads.projectReferencesQuery(id), reads.projectNotesQuery(id), reads.sessionsQuery()];
});
export const preloadSkills = onIntent((reads, { params, location }) => {
  const gateway = adminGatewayFromSearch(location.search);
  const id = param(params.id);
  return [id ? reads.skillQuery(gateway, id) : reads.skillsQuery(gateway)];
});

const settings: Record<string, (reads: PageReads, gateway: GatewayName) => Queries> = {
  "general": (reads) => !capabilities.multiUser || isSuperadmin(capabilities.user?.role) ? [reads.quotaQuery()] : [],
  "features": (reads, gateway) => [reads.featuresQuery(gateway)],
  "agent-conversations": (reads, gateway) => [reads.agentConversationsSettingsQuery(gateway)],
  "projects": (reads, gateway) => [reads.projectsSettingsQuery(gateway)],
  "linked-gateways": (reads) => [reads.linkedGatewaysQuery()],
  "linked-devices": (reads) => [reads.gatewayLinksQuery()],
  "local-clis": (reads, gateway) => [reads.runtimesQuery(gateway)],
  "server-clis": (reads, gateway) => [reads.runtimesQuery(gateway)],
  "extensions": (reads, gateway) => [reads.releaseCatalogQuery(gateway)],
  "mcp-servers": (reads, gateway) => gateway !== undefined || capabilities.extensions.mcp ? [reads.mcpCatalogQuery(gateway)] : [],
  "skills": (reads, gateway) => [reads.adminSkillsQuery(gateway)],
  "subagents": (reads, gateway) => [reads.subagentsQuery(gateway)],
  "quota": (reads) => [reads.quotaQuery()],
  "users": (reads, gateway) => [reads.usersQuery(gateway)],
  "teams": (reads, gateway) => [reads.teamsQuery(gateway), reads.teamlessQuery(gateway)],
  "agent-management": (reads, gateway) => [reads.managementModeQuery(gateway), reads.cliRuntimesQuery(gateway),
    reads.contextAccessQuery(gateway), reads.subagentsQuery(gateway)],
};
export const preloadSettings = (page: string) => onIntent((reads, { location }) => settings[page]!(reads, adminGatewayFromSearch(location.search)));
