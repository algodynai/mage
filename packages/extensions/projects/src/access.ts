// Who may use Projects in a run. The owner comes from the verified run context only, never from a tool input.
import type { ExtensionRunInfo, GatewayConfig } from "@mage/shared";

export type RunContext = {
  config: GatewayConfig;
  /** The verified account of the run. Unset on a single-user gateway. */
  userId?: string;
  sessionId?: string;
  run?: ExtensionRunInfo;
};

/** The owner of the run (an account ID or `local`), or nothing when this run gets no Projects. */
export async function projectOwner({ config, userId, sessionId, run }: RunContext): Promise<string | undefined> {
  // Main and private threads only: no rooms, shared channels, jobs or agent runs.
  if (sessionId !== "durable-main" && !sessionId?.startsWith("thread:")) return undefined;
  if (run?.background || run?.sender?.kind === "agent") return undefined;
  return projectAccount(config, userId);
}

/** The account rule, also for a person without a run: the owner of their projects, or nothing. */
export async function projectAccount(config: GatewayConfig, userId?: string): Promise<string | undefined> {
  if (!config.extensions?.multiUser?.enabled) return userId ?? "local";
  if (!userId) return undefined;
  const { getMultiUserRuntime, getEligibleAccount } = await import("@mage/extension-multi-user");
  const runtime = getMultiUserRuntime();
  const role = runtime && getEligibleAccount(runtime.db, userId)?.role;
  return role === "admin" || role === "superadmin" ? userId : undefined;
}
