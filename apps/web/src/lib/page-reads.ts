import { fetchUsers } from "../api/admin";
import { fetchAgentConversationsSettings } from "../api/agent-conversations-settings";
import { fetchProjectsSettings } from "../api/projects-settings";
import { fetchCliRuntimes, fetchContextAccess, fetchManagementMode } from "../api/agent-management";
import { fetchAgents, fetchAgentSessions } from "../api";
import { fetchChatProject, fetchChatProjectFiles, fetchChatProjectNotes, fetchChatProjectReferences } from "../api/chat-projects";
import { gatewayKey, type GatewayName } from "../api/gateway";
import { fetchFeatures } from "../api/features";
import { fetchGatewayLinks } from "../api/gateway-link";
import { fetchMainAgentPreference } from "../api/main-agent";
import { fetchMcpCatalog } from "../api/mcp-servers";
import { fetchModelQuota } from "../api/model-quota";
import { fetchLinkRows } from "../api/relay-link";
import { fetchReleaseCatalog } from "../api/release-catalog";
import { fetchRoom, fetchRoomText, type RoomRef } from "../api/rooms";
import { fetchScheduleRuns, fetchSchedules } from "../api/schedules";
import { fetchRuntimeStatuses } from "../api/runtime-status";
import { fetchAdminSkills, fetchSkill, fetchSkills } from "../api/skills";
import { fetchSubagentsSettings } from "../api/subagents-settings";
import { fetchTeamlessUsers, fetchTeams } from "../api/teams";
import { fetchAdminTopExtensions } from "../api/top-extensions";
import { fetchWebhookCalls } from "../api/webhooks";
import { agentsKey } from "./agent-list";
import { listArchivedRooms } from "./rooms";
import type { CachedQuery } from "./cached-read";

/** The GET reads that a page shows from its first frame, shared by the page and by the preload of its links. */
const query = <T>(gateway: GatewayName, path: string[], read: () => Promise<T>): CachedQuery<T> => ({ key: gatewayKey(gateway, ...path), read });

export const agentsQuery = () => ({ key: agentsKey, read: fetchAgents });
export const mainAgentQuery = () => query(undefined, ["main-agent"], fetchMainAgentPreference);
export const sessionsQuery = () => query(undefined, ["sessions"], async () => (await fetchAgentSessions({ strict: true })).items);
export const archivedSessionsQuery = () => query(undefined, ["archived-sessions"],
  async () => (await fetchAgentSessions({ includeArchived: true, strict: true })).items.filter((session) => session.archived !== null));

export const projectQuery = (id: string) => query(undefined, ["project", id], () => fetchChatProject(id));
export const projectFilesQuery = (id: string) => query(undefined, ["project", id, "files"], async () => (await fetchChatProjectFiles(id)).items);
export const projectReferencesQuery = (id: string) => query(undefined, ["project", id, "references"], async () => (await fetchChatProjectReferences(id)).items);
export const projectNotesQuery = (id: string) => query(undefined, ["project", id, "notes"], () => fetchChatProjectNotes(id));

export const roomQuery = (room: RoomRef) => query(room.gateway, ["room", room.id], () => fetchRoom(room));
export const roomTextQuery = (room: RoomRef, section: "instructions" | "notes") =>
  query(room.gateway, ["room", room.id, section], () => fetchRoomText(room, section));
export const archivedRoomsQuery = () => query(undefined, ["archived-rooms"], listArchivedRooms);

export const schedulesQuery = (agentId: string, gateway: GatewayName) => query(gateway, ["schedules", agentId], () => fetchSchedules(agentId, gateway));
export const scheduleRunsQuery = (agentId: string, jobId: string, gateway: GatewayName) =>
  query(gateway, ["schedule-runs", agentId, jobId], () => fetchScheduleRuns(agentId, jobId, gateway));
export const webhookCallsQuery = (agentId: string, name: string, gateway: GatewayName) =>
  query(gateway, ["webhook-calls", agentId, name], async () => {
    const calls = await fetchWebhookCalls(agentId, name, gateway);
    return Array.isArray(calls) ? calls : [];
  });

export const skillsQuery = (gateway: GatewayName) => query(gateway, ["skills"], () => fetchSkills(gateway));
export const skillQuery = (gateway: GatewayName, id: string) => query(gateway, ["skill", id], () => fetchSkill(id, gateway));

/** A hung answer must end, or it would block the next poll. */
async function readQuota() {
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => { controller.abort(); reject(new Error("Quota request timed out.")); }, 30_000);
  });
  try { return await Promise.race([fetchModelQuota(controller.signal), timeout]); }
  finally { clearTimeout(deadline!); }
}
export const quotaQuery = () => query(undefined, ["quota"], readQuota);
export const usersQuery = (gateway: GatewayName) => query(gateway, ["users"], () => fetchUsers(gateway));
export const teamsQuery = (gateway: GatewayName) => query(gateway, ["teams"], () => fetchTeams(gateway));
export const teamlessQuery = (gateway: GatewayName) => query(gateway, ["teamless"], () => fetchTeamlessUsers(gateway));
export const releaseCatalogQuery = (gateway: GatewayName) => query(gateway, ["release-catalog"], () => fetchReleaseCatalog(gateway));
export const visibilityQuery = (gateway: GatewayName) => query(gateway, ["visibility"], () => fetchAdminTopExtensions(gateway));
export const mcpCatalogQuery = (gateway: GatewayName) => query(gateway, ["mcp-catalog"], () => fetchMcpCatalog(gateway));
export const adminSkillsQuery = (gateway: GatewayName) => query(gateway, ["admin-skills"], () => fetchAdminSkills(gateway));
export const subagentsQuery = (gateway: GatewayName) => query(gateway, ["subagents"], () => fetchSubagentsSettings(gateway));
export const agentConversationsSettingsQuery = (gateway: GatewayName) =>
  query(gateway, ["agent-conversations-settings"], () => fetchAgentConversationsSettings(gateway));
export const projectsSettingsQuery = (gateway: GatewayName) =>
  query(gateway, ["projects-settings"], () => fetchProjectsSettings(gateway));
export const featuresQuery = (gateway: GatewayName) => query(gateway, ["features"], () => fetchFeatures(gateway));
export const runtimesQuery = (gateway: GatewayName) => query(gateway, ["runtimes"], () => fetchRuntimeStatuses(false, gateway));
export const managementModeQuery = (gateway: GatewayName) => query(gateway, ["management-mode"], () => fetchManagementMode(gateway));
export const cliRuntimesQuery = (gateway: GatewayName) => query(gateway, ["cli-runtimes"], () => fetchCliRuntimes(gateway));
export const contextAccessQuery = (gateway: GatewayName) => query(gateway, ["context-details"], () => fetchContextAccess(gateway));
export const linkedGatewaysQuery = () => query(undefined, ["linked-gateways"], fetchLinkRows);
export const gatewayLinksQuery = () => query(undefined, ["gateway-links"], fetchGatewayLinks);
