import type { RoutePreloadFunc, RoutePreloadFuncArgs } from "@solidjs/router";
import type { GatewayName } from "../api/gateway";
import { prefetch, type CachedQuery } from "./cached-read";
import { capabilities } from "./capabilities";
import { dashboardsQuery } from "./dashboard-list";
import {
  adminSkillsQuery, agentConversationsSettingsQuery, agentsQuery, archivedSessionsQuery, cliRuntimesQuery, featuresQuery, gatewayLinksQuery, linkedGatewaysQuery, mainAgentQuery, managementModeQuery,
  mcpCatalogQuery, projectFilesQuery, projectNotesQuery, projectQuery, projectReferencesQuery, quotaQuery, releaseCatalogQuery,
  roomQuery, runtimesQuery, sessionsQuery, skillQuery, skillsQuery, subagentsQuery, teamlessQuery, teamsQuery, usersQuery,
} from "./page-reads";
import { decodeRouteParam } from "./path";
import { isSuperadmin } from "./roles";
import { adminGatewayFromSearch } from "./settings-nav";

type Queries = CachedQuery<unknown>[];
type Preload = RoutePreloadFunc<void>;

/** Reads the data of a page while the pointer or the focus is on its link. The page itself reads on a navigation. */
const onIntent = (queries: (args: RoutePreloadFuncArgs) => Queries): Preload => (args) => {
  if (args.intent === "preload") for (const query of queries(args)) prefetch(query);
};
const param = (value: string | undefined) => value === undefined ? undefined : decodeRouteParam(value);

export const preloadAgents = onIntent(() => [agentsQuery(), mainAgentQuery()]);
export const preloadDashboards = onIntent(({ params }) => [dashboardsQuery(param(params.gateway))]);
export const preloadRoom = onIntent(({ params }) => [roomQuery({ id: decodeRouteParam(params.roomId!), gateway: param(params.gateway) })]);
export const preloadArchive = onIntent(() => [archivedSessionsQuery()]);
export const preloadProject = onIntent(({ params }) => {
  const id = params.id!;
  return [projectQuery(id), projectFilesQuery(id), projectReferencesQuery(id), projectNotesQuery(id), sessionsQuery()];
});
export const preloadSkills = onIntent(({ params, location }) => {
  const gateway = adminGatewayFromSearch(location.search);
  const id = param(params.id);
  return [id ? skillQuery(gateway, id) : skillsQuery(gateway)];
});

const settings: Record<string, (gateway: GatewayName) => Queries> = {
  "general": () => !capabilities.multiUser || isSuperadmin(capabilities.user?.role) ? [quotaQuery()] : [],
  "features": (gateway) => [featuresQuery(gateway)],
  "agent-conversations": (gateway) => [agentConversationsSettingsQuery(gateway)],
  "linked-gateways": () => [linkedGatewaysQuery()],
  "linked-devices": () => [gatewayLinksQuery()],
  "local-clis": (gateway) => [runtimesQuery(gateway)],
  "server-clis": (gateway) => [runtimesQuery(gateway)],
  "extensions": (gateway) => [releaseCatalogQuery(gateway)],
  "mcp-servers": (gateway) => gateway !== undefined || capabilities.extensions.mcp ? [mcpCatalogQuery(gateway)] : [],
  "skills": (gateway) => [adminSkillsQuery(gateway)],
  "subagents": (gateway) => [subagentsQuery(gateway)],
  "quota": () => [quotaQuery()],
  "users": (gateway) => [usersQuery(gateway)],
  "teams": (gateway) => [teamsQuery(gateway), teamlessQuery(gateway)],
  "agent-management": (gateway) => [managementModeQuery(gateway), cliRuntimesQuery(gateway), subagentsQuery(gateway)],
};
export const preloadSettings = (page: string) => onIntent(({ location }) => settings[page]!(adminGatewayFromSearch(location.search)));
