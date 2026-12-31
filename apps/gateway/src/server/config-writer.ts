import fs from "node:fs/promises";
import path from "node:path";
import type { SubagentRuntimeProfile } from "@mage/shared";
import { withAgentsLock } from "../agent-management/files.js";
import { CONFIG_DIR, getConfigPath } from "../config/index.js";
import { upsertEnvVars } from "../extensions/agent-config-writer.js";
import { reloadAfterExtensionWrite } from "../extensions/reload.js";
import { writeFileAtomic, writeJsonAtomic } from "../util/atomic-write.js";

export type Profile = SubagentRuntimeProfile & Record<string, unknown>;
export type ModelPicks = Record<string, { fast?: string; strong?: string }>;
export type Settings = { enabled?: boolean; builtinModels?: boolean; modelPicks?: ModelPicks; profiles?: Profile[] };
export type RawConfig = {
  agentConversations?: { enabled?: boolean; hopLimit?: number };
  server?: { baseUrl?: string };
  web?: { baseUrl?: string };
  gateway?: { port?: number };
  remoteAccess?: { hostName?: string; uiPort?: number };
  extensions?: {
    multiUser?: Record<string, unknown>;
    subagents?: Settings;
    projects?: Record<string, unknown>;
    scheduler?: { enabled?: boolean };
    orchestrator?: { enabled?: boolean; projects?: string[]; concurrency?: { global?: number } };
    langfuse?: Record<string, unknown>;
  };
};

export async function readRawConfig(file: string) {
  const text = await fs.readFile(file, "utf8");
  return { text, config: JSON.parse(text) as RawConfig };
}

/** Set variables in `$MAGE_HOME/.env` and in this process, and give the way back. */
async function writeEnv(vars: Record<string, string>): Promise<() => Promise<void>> {
  // The env write replaces its target, so links are followed first, also to a file that is not there yet.
  let file = path.join(CONFIG_DIR, ".env");
  for (let hop = 0; ; hop++) {
    const target = await fs.readlink(file).catch(() => undefined);
    if (!target) break;
    // Linux and macOS give up on a longer chain. To replace a link of it would lose the chain.
    if (hop === 40) throw new Error("Too many links: .env");
    file = path.resolve(path.dirname(file), target);
  }
  const before = await fs.readFile(file, "utf8").then(
    async (text) => ({ text, mode: { exact: (await fs.stat(file)).mode & 0o7777 } }),
    (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return undefined; });
  const previous = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  await upsertEnvVars(file, vars);
  // `loadEnvFile` keeps a variable that is already set.
  Object.assign(process.env, vars);
  return async () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (before) await writeFileAtomic(file, before.text, before.mode);
    else await fs.rm(file, { force: true });
  };
}

/**
 * Change `mage.json` and apply it: agents lock, atomic write, reload, and file rollback if the write or the reload fails.
 * A change can return variables for `$MAGE_HOME/.env`.
 */
export async function writeConfig(change: (config: RawConfig) => Record<string, string> | void | Promise<void>): Promise<void> {
  await withAgentsLock(path.join(CONFIG_DIR, "agents"), () => reloadAfterExtensionWrite(undefined, async () => {
    const file = await fs.realpath(getConfigPath());
    const [{ text, config }, stat] = await Promise.all([readRawConfig(file), fs.stat(file)]);
    const vars = await change(config);
    const mode = { exact: stat.mode & 0o7777 };
    const restoreEnv = vars ? await writeEnv(vars) : undefined;
    try {
      await writeJsonAtomic(file, config, mode);
    } catch (error) {
      await restoreEnv?.();
      throw error;
    }
    return async () => {
      await writeFileAtomic(file, text, mode);
      await restoreEnv?.();
    };
  }));
}
