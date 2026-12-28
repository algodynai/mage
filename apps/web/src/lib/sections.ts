import { RUN_ROUTE_PATTERN } from "./path";

export type SectionId =
  | "chats" | "open-loops" | "agents" | "agent-conversations" | "orchestrator"
  | "skills" | "dashboards" | "artifacts" | "settings";

export type Section = { id: SectionId; title: string };

const titles: Record<SectionId, string> = {
  chats: "Chats",
  "open-loops": "Open loops",
  agents: "Agents",
  "agent-conversations": "Agent Conversations",
  orchestrator: "Orchestrator",
  skills: "Skills",
  dashboards: "Dashboards",
  artifacts: "Artifacts",
  settings: "Settings",
};

const homes: Record<SectionId, string> = {
  chats: "/",
  "open-loops": "/open-loops",
  agents: "/agents",
  "agent-conversations": "/agent-conversations",
  orchestrator: "/orchestrator",
  skills: "/skills",
  dashboards: "/dashboards",
  artifacts: "/artifacts",
  settings: "/settings",
};

/** The default destination when entering a section. */
export function sectionHome(section: SectionId): string {
  return homes[section];
}

// First path segment (after the base path) to section. Anything not listed belongs to Chats,
// so rooms, projects, shared chats, Archive, Teams and extension routes keep the agent list.
const owners: Record<string, SectionId> = {
  "open-loops": "open-loops",
  agents: "agents",
  "agent-conversations": "agent-conversations",
  orchestrator: "orchestrator",
  skills: "skills",
  dashboards: "dashboards",
  artifacts: "artifacts",
  "remote-dashboards": "dashboards",
  settings: "settings",
  // Old settings URLs redirect, and a redirect must not flash the Chats sidebar.
  admin: "settings",
  account: "settings",
  "remote-gateways": "settings",
};

/** The section a path (without base) belongs to. Single source for the rail, sidebar host, gear and top bar. */
export function sectionForPath(pathname: string): Section {
  if (RUN_ROUTE_PATTERN.test(pathname)) return { id: "chats", title: titles.chats };
  const segment = pathname.split("/")[1] ?? "";
  const id = Object.hasOwn(owners, segment) ? owners[segment] : "chats";
  return { id, title: titles[id] };
}
