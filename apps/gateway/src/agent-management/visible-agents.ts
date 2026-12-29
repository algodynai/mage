import type { AgentConfig } from "@mage/shared";
import { cliRuntimeAllowed, isCliRuntimeAgent, readCliRuntimesMode } from "./cli-runtimes.js";

/** The agents that an account of a multi-user gateway can see, by its ID and role. */
export async function agentsVisibleTo(agents: AgentConfig[], user: { id: string; role?: string | string[] | null }) {
  const { getAgentFilter } = await import("@mage/extension-multi-user");
  const visible = getAgentFilter(user.id, user.role)(agents);
  // Below the level, CLI runtime agents are hidden. With the mode off they stay listed.
  const { mode } = readCliRuntimesMode();
  return mode === "off" || cliRuntimeAllowed(mode, typeof user.role === "string" ? user.role : undefined)
    ? visible : visible.filter((agent) => !isCliRuntimeAgent(agent));
}
