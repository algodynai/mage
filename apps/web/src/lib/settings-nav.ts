import type { IconName } from "../components/ui/Icon";
import { createEffect, mapArray } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { gatewayLinksRevision } from "../api/relay-link";
import { heldRequester, holdRequester } from "./gateway-update";
import { adminGatewayFromSearch, useGatewayDirectory } from "./gateway-choice";
import { stripBase } from "./path";
import { useRequester, type Requester } from "./requester";

export type SettingsItem = { page: string; label: string; icon: IconName };
export type SettingsScope = "account" | "config" | "admin";

export const settingsHome = "/settings";
const users: SettingsItem = { page: "users", label: "Users", icon: "user-round" };
const teams: SettingsItem = { page: "teams", label: "Teams", icon: "users" };
const agentManagement: SettingsItem = { page: "agent-management", label: "Agent management", icon: "bot" };
const features: SettingsItem = { page: "features", label: "Features", icon: "toggle-right" };
const providers: SettingsItem = { page: "providers", label: "Providers", icon: "key-round" };
const serverClis: SettingsItem = { page: "server-clis", label: "Server CLIs", icon: "terminal" };
const updates: SettingsItem = { page: "updates", label: "Updates", icon: "refresh-cw" };
const linkedItems: SettingsItem[] = [
  { page: "extensions", label: "Extensions", icon: "blocks" },
  { page: "mcp-servers", label: "MCP servers", icon: "plug" },
  { page: "skills", label: "Skills", icon: "book-open" },
];
const projects: SettingsItem = { page: "projects", label: "Projects", icon: "folder-kanban" };
const agentConversations: SettingsItem = { page: "agent-conversations", label: "Agent Conversations", icon: "bot-message-square" };
const quota: SettingsItem = { page: "quota", label: "Quota", icon: "gauge" };

/** This computer's own setup, for a single-user gateway. */
export const configurationItems: SettingsItem[] = [
  features,
  providers,
  { page: "local-clis", label: "Local CLIs", icon: "terminal" },
  ...linkedItems,
  agentConversations,
  { page: "subagents", label: "Subagents", icon: "git-fork" },
  quota,
];
const configurationPages = new Set(configurationItems.map((item) => item.page));

const switchedPages: Record<string, string> = { "agent-conversations": "agentConversations", subagents: "subagents", projects: "projects" };

/** A feature that is off has no settings page. `enabled` reads the capabilities of the gateway of the page. */
export function isPageOff(page: string, enabled: (extension: string) => boolean) {
  const extension = switchedPages[page];
  return extension !== undefined && !enabled(extension);
}

/** Where a settings URL sits: its scope and page. `page` is empty on `/settings` itself. */
export function settingsRoute(pathname: string): { scope: SettingsScope; page?: string } | undefined {
  const [, root, first, second] = stripBase(pathname).replace(/\/$/, "").split("/");
  if (root !== "settings") return undefined;
  if (first === "admin") return { scope: "admin", page: second };
  return { scope: first && configurationPages.has(first) ? "config" : "account", page: first };
}

export function adminRole(requester?: Requester) {
  if (!requester?.ready || requester.unknown) return;
  if (!requester.multiUser) return "Single-user";
  if (requester.isSuperadmin) return "Superadmin";
  if (requester.isStaff) return "Admin";
}

/** The Administration pages of one gateway, in sidebar order. */
export function adminItems(requester?: Requester): SettingsItem[] {
  const role = adminRole(requester);
  if (!role) return [];
  const quotaItems = requester?.gateway === undefined ? [quota] : [];
  if (role === "Single-user") return [...linkedItems, ...quotaItems];
  if (role === "Admin") return [users, teams];
  const conversations = isPageOff(agentConversations.page, requester!.isExtensionEnabled) ? [] : [agentConversations];
  const projectItems = isPageOff(projects.page, requester!.isExtensionEnabled) ? [] : [projects];
  // Only a linked gateway has the Updates page.
  const updateItems = requester?.gateway !== undefined && requester.gatewayUpdate ? [updates] : [];
  return [...updateItems, users, teams, agentManagement, features, ...(requester?.modelAccess ? [providers] : []), ...(requester?.localClis ? [serverClis] : []), ...linkedItems, ...projectItems, ...conversations, ...quotaItems];
}

export { adminGatewayFromSearch };

export function adminHref(page: string, gateway?: GatewayName) {
  const path = `${settingsHome}/admin/${page}`;
  return gateway === undefined ? path : `${path}?gateway=${encodeURIComponent(gateway)}`;
}

/** The same Administration page on a gateway when its role allows it, else that gateway's first page. */
export function adminPathFor(requester: Requester, page?: string) {
  const items = adminItems(requester);
  const target = items.find((item) => item.page === page) ?? items.find((item) => item.page !== updates.page);
  return target ? adminHref(target.page, requester.gateway) : `${settingsHome}/general`;
}

/**
 * The linked gateways, each with its requester. `names` holds those where you hold an admin role,
 * `members` those where you are only a member. A link added or removed refreshes both.
 */
export function useAdminGateways() {
  const local = useRequester(() => undefined);
  const directory = useGatewayDirectory(() => local().ready && !local().multiUser && !local().unknown, gatewayLinksRevision);
  const linked = mapArray(() => {
    const list = directory();
    return list?.state === "ready" ? list.names : [];
  }, (name) => {
    const live = useRequester(() => name, gatewayLinksRevision);
    createEffect(() => {
      const value = live();
      if (value.ready && !value.unknown && value.gatewayUpdate) holdRequester(name, value);
    });
    // A gateway that restarts for an update cannot answer. It keeps its place and its rights.
    return { name, requester: () => heldRequester(name, live()) ?? live() };
  });
  const requesterFor = (name?: GatewayName) => name === undefined ? local() : linked().find((item) => item.name === name)?.requester();
  return {
    requesterFor,
    names: () => linked().filter(({ requester }) => !!adminRole(requester())).map(({ name }) => name),
    members: () => linked().filter(({ requester }) => {
      const value = requester();
      return value.ready && !value.unknown && value.multiUser && !adminRole(value);
    }).map(({ name }) => name),
    /** Every linked gateway has answered, so `names` is final. */
    settled: () => !!directory() && linked().every(({ requester }) => requester().ready),
  };
}
