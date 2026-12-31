// Who may use Projects, and who may choose any folder. The owner of a run comes from the verified run context only,
// never from a tool input. Each answer reads the config that it gets and the role of the account now.
import type { ExtensionRunInfo, GatewayConfig } from "@mage/shared";
import { z } from "zod";

/** Each level includes the levels above it: `admin` also means superadmins. `off` includes nobody. */
export const LevelSchema = z.enum(["off", "superadmin", "admin", "anyone"]);
export type Level = z.infer<typeof LevelSchema>;
const rank: Record<Level, number> = { off: 0, superadmin: 1, admin: 2, anyone: 3 };

/** The three keys of `extensions.projects`, with their defaults. They have no effect on a single-user gateway. */
export function projectSettings(config: GatewayConfig): { use: Level; chooseFolder: Level; projectsFolder?: string } {
  const { use = "admin", chooseFolder = "admin", projectsFolder } =
    (config.extensions?.projects ?? {}) as { use?: Level; chooseFolder?: Level; projectsFolder?: string };
  return { use, chooseFolder, ...(projectsFolder && { projectsFolder }) };
}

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
  return userId && await allows(projectSettings(config).use, userId) ? userId : undefined;
}

/** True when the person can point a project at any folder of the server. Both settings must allow it. */
export async function canChooseFolder(config: GatewayConfig, userId?: string): Promise<boolean> {
  if (!config.extensions?.multiUser?.enabled) return true;
  const { use, chooseFolder } = projectSettings(config);
  return !!userId && await allows(use, userId) && await allows(chooseFolder, userId);
}

/** A person who cannot choose a folder needs the Projects folder. */
export async function canCreateProject(config: GatewayConfig, userId?: string): Promise<boolean> {
  return !!await projectAccount(config, userId) &&
    (await canChooseFolder(config, userId) || projectSettings(config).projectsFolder !== undefined);
}

async function allows(level: Level, userId: string): Promise<boolean> {
  const { getMultiUserRuntime, getEligibleAccount } = await import("@mage/extension-multi-user");
  const runtime = getMultiUserRuntime();
  const account = runtime && getEligibleAccount(runtime.db, userId);
  if (!account) return false;
  const needs = account.role === "superadmin" ? rank.superadmin : account.role === "admin" ? rank.admin : rank.anyone;
  return rank[level] >= needs;
}
