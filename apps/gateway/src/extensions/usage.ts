import fs from "node:fs";
import path from "node:path";
import type { AgentConfig, GatewayConfig } from "@mage/shared";
import { getWorkingAgents, type WorkingAgent } from "../agents/working-agents.js";
import { enabledForAgent } from "../capabilities/catalog.js";
import { affectedExtensionIds, getExtensionRuntime, getLoadedExtensions } from "./registry.js";

function isMcpDisabledForAgent(agent: AgentConfig): boolean {
  const extensions = agent.extensions as Record<string, unknown> | undefined;
  const mcp = extensions?.mcp;
  return typeof mcp === "object" && mcp !== null && !Array.isArray(mcp) && (mcp as { enabled?: unknown }).enabled === false;
}

function hasMcpServers(agent: AgentConfig): boolean {
  const workspace = agent.workspaceDir ?? agent.workspace;
  if (!workspace) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workspace, "mcp.json"), "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
    const { mcpServers, sharedServers } = raw as { mcpServers?: unknown; sharedServers?: unknown };
    if (typeof mcpServers === "object" && mcpServers !== null && !Array.isArray(mcpServers) && Object.keys(mcpServers).length > 0) {
      return true;
    }
    return Array.isArray(sharedServers) && sharedServers.some((name) => typeof name === "string" && name.length > 0);
  } catch {
    return false;
  }
}

/** Working local agents that depend on the given extension (directly, via a dependent, via runtime, or via MCP). */
export function getExtensionUsers(config: GatewayConfig, extensionId: string): WorkingAgent[] {
  const working = getWorkingAgents(config);
  if (working.length === 0) return [];

  const affected = affectedExtensionIds(extensionId, getLoadedExtensions());
  const runtimes = getExtensionRuntime().getAgentRuntimes();
  const agents = new Map(config.agents.map((agent) => [agent.id, agent]));

  return working.filter(({ id }) => {
    const agent = agents.get(id);
    if (!agent) return false;
    for (const candidate of affected) {
      if (enabledForAgent(agent, candidate)) return true;
    }
    const runtimeEntry = agent.sdk ? runtimes.get(agent.sdk) : undefined;
    if (runtimeEntry && affected.has(runtimeEntry.extensionId)) return true;
    if (extensionId === "mcp" && !isMcpDisabledForAgent(agent) && hasMcpServers(agent)) return true;
    return false;
  });
}
