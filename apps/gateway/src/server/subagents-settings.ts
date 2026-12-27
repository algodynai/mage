import fs from "node:fs/promises";
import path from "node:path";
import { HopLimitSchema, SubagentRuntimeCliSchema, SubagentRuntimeProfileSchema, type SettingsAuditChange, type SubagentRuntimeCli, type SubagentRuntimeProfile } from "@mage/shared";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { withAgentsLock } from "../agent-management/files.js";
import { diffSettings } from "../audit/diff.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { upsertEnvVars } from "../extensions/agent-config-writer.js";
import { CONFIG_DIR, getConfigPath } from "../config/index.js";
import { modelListResponse, type createModelAccess } from "../desktop/model-access.js";
import { ExtensionOperationBusyError, isExtensionLoaded } from "../extensions/registry.js";
import { reloadAfterExtensionWrite } from "../extensions/reload.js";
import { readRuntimeStatuses } from "../extensions/runtime-status.js";
import { credentialedPiSubagentModels } from "../sdk/pi/subagent.js";
import { configuredHopLimit, DEFAULT_HOP_LIMIT } from "../durable/hop-limit.js";
import { writeFileAtomic, writeJsonAtomic } from "../util/atomic-write.js";

type Profile = SubagentRuntimeProfile & Record<string, unknown>;
type Settings = { enabled?: boolean; builtinModels?: boolean; profiles?: Profile[] };
type RawConfig = {
  agentConversations?: { enabled?: boolean; hopLimit?: number };
  extensions?: {
    subagents?: Settings;
    scheduler?: { enabled?: boolean };
    orchestrator?: { enabled?: boolean; projects?: string[]; concurrency?: { global?: number } };
    langfuse?: Record<string, unknown>;
  };
};
type InstallState = "installed" | "not-installed" | "unknown";

const cliRuntimes = {
  codex: "codex",
  claude: "claude-code",
  pi: "pi-cli",
  opencode: "opencode",
  antigravity: "antigravity",
  grok: "grok",
} satisfies Record<SubagentRuntimeCli, string>;

async function cliInstallStates() {
  const statuses = await readRuntimeStatuses({ refresh: false });
  const state = (id: string): InstallState => {
    const current = statuses.find((runtime) => runtime.id === id)?.state;
    if (current === "not-installed") return "not-installed";
    if (!current || current === "unknown") return "unknown";
    return "installed";
  };
  return Object.fromEntries(SubagentRuntimeCliSchema.options.map((cli) => [cli, state(cliRuntimes[cli])]));
}

async function builtInModels() {
  type Model = { model: string; name: string };
  const providers = new Map<string, { provider: string; fast?: Model; strong?: Model }>();
  for (const { provider, model, name, tier } of await credentialedPiSubagentModels()) {
    if (!tier) continue;
    const entry = providers.get(provider) ?? { provider };
    if (tier.includes("fast")) entry.fast = { model, name };
    if (tier.includes("strong")) entry.strong = { model, name };
    providers.set(provider, entry);
  }
  return [...providers.values()];
}

async function readRawConfig(file: string) {
  const text = await fs.readFile(file, "utf8");
  return { text, config: JSON.parse(text) as RawConfig };
}

async function readSettings(showsHopLimit: boolean) {
  const { config } = await readRawConfig(getConfigPath());
  const subagents = config.extensions?.subagents;
  const available = isExtensionLoaded("subagents");
  const [builtin, clis] = await Promise.all([builtInModels(), cliInstallStates()]);
  // The page hides the section for an account without Natural conversations, which the setting does nothing for.
  const hopLimit = showsHopLimit ? { hopLimit: config.agentConversations?.hopLimit ?? DEFAULT_HOP_LIMIT } : {};
  return { available, builtinModels: subagents?.builtinModels !== false, profiles: subagents?.profiles ?? [], builtin, clis, ...hopLimit };
}

class SubagentsOff extends Error {}
class ProfileNotFound extends Error {}
class InvalidProfile extends Error {
  constructor(readonly fields: { name?: string; model?: string }) { super("Invalid profile"); }
}

function reasoningOf(profile: Profile | undefined) {
  return profile?.reasoningEffort ?? (profile?.cli ? profile.reasoning : undefined) ?? profile?.thinking;
}

const reasoningLevels = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

function updateProfile(input: Record<string, unknown>, profiles: Profile[], index: number): Profile {
  const previous = profiles[index];
  const { name, description, runtime, provider, cli, model, reasoningEffort } = input;
  const fields: InvalidProfile["fields"] = {};
  if (typeof name !== "string" || !name.trim()) fields.name = "Give the profile a name.";
  else if (name !== previous?.name && !/^[A-Za-z0-9_-]+$/.test(name)) fields.name = "Use letters, digits, - and _ only.";
  else if (profiles.some((profile, i) => i !== index && profile.name === name)) fields.name = `A profile named ${name} already exists.`;
  const result: Record<string, unknown> = { ...previous, name };
  if (typeof description === "string" && description.trim()) result.description = description;
  else delete result.description;

  if (runtime === "pi-sdk" && cli === undefined && typeof provider === "string" && provider.trim() && typeof model === "string" && model.trim()) {
    result.runtime = runtime;
    result.provider = provider;
    result.model = model;
    delete result.cli;
  } else if (runtime === undefined && SubagentRuntimeCliSchema.safeParse(cli).success && (model === undefined || typeof model === "string" && model.trim())) {
    result.cli = cli;
    if (model === undefined) delete result.model;
    else result.model = model;
    delete result.runtime;
    delete result.provider;
  } else {
    fields.model = "Pick a model.";
  }

  if (reasoningEffort !== reasoningOf(previous)) {
    delete result.reasoningEffort;
    delete result.reasoning;
    delete result.thinking;
    if (typeof reasoningEffort === "string" && reasoningLevels.has(reasoningEffort)) result.reasoningEffort = reasoningEffort;
    else if (reasoningEffort !== undefined) fields.model = "Pick a model.";
  } else if (result.runtime === "pi-sdk" && result.reasoningEffort === undefined && result.reasoning !== undefined && reasoningEffort !== undefined) {
    // Preserve the effective value when moving from a CLI-only alias to Pi SDK.
    result.reasoningEffort = reasoningEffort;
  }
  if (fields.name || fields.model || description !== undefined && typeof description !== "string") {
    throw new InvalidProfile(fields);
  }
  if (!SubagentRuntimeProfileSchema.safeParse(result).success) throw new InvalidProfile({ model: "Pick a model." });
  return result as Profile;
}

function auditProfile(profile?: Profile) {
  return profile && { name: profile.name, cli: profile.cli, runtime: profile.runtime, provider: profile.provider,
    model: profile.model, description: profile.description, reasoningEffort: reasoningOf(profile) };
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

type Page = { action: string; targetType: string; failed: string };
const subagentsPage: Page = { action: "subagents.update", targetType: "subagents", failed: "Could not save subagent settings." };
const conversationsPage: Page = { action: "agent_conversations.update", targetType: "agent_conversations",
  failed: "Could not save Agent Conversations settings." };

async function saveConfig(c: Context, change: (config: RawConfig) => SettingsAuditChange[], page = subagentsPage) {
  try {
    const actor = await getAuditActor(c);
    let changes: SettingsAuditChange[] = [];
    await writeConfig((config) => { changes = change(config); });
    if (changes.length) {
      recordSettingsChange({ ...actor, actorUserId: actor.actorUserId ?? "local", action: page.action,
        targetType: page.targetType, changes });
    }
    return c.json({ ok: true });
  } catch (error) {
    if (error instanceof SubagentsOff) return c.json({ error: "subagents_off" }, 409);
    if (error instanceof ExtensionOperationBusyError) return c.json({ error: error.message }, 409);
    if (error instanceof ProfileNotFound) return c.json({ error: "profile_not_found" }, 404);
    if (error instanceof InvalidProfile) return c.json({ error: "invalid_profile", fields: error.fields }, 400);
    return c.json({ error: page.failed }, 500);
  }
}

/** A change of `extensions.subagents`, which needs the extension. */
function saveSettings(c: Context, change: (settings: Settings) => SettingsAuditChange[]) {
  return saveConfig(c, (config) => {
    const settings = { ...config.extensions?.subagents };
    if (!isExtensionLoaded("subagents") || settings.enabled === false) throw new SubagentsOff();
    const changes = change(settings);
    config.extensions = { ...config.extensions, subagents: settings };
    return changes;
  });
}

/** The default limit is not stored. The switch of the feature is in the same key and stays. */
async function saveHopLimit(c: Context, page = subagentsPage) {
  const body = await c.req.json<{ hopLimit?: unknown }>().catch(() => null);
  const parsed = HopLimitSchema.safeParse(body?.hopLimit);
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  const hopLimit = parsed.data;
  return saveConfig(c, (config) => {
    const { hopLimit: before = DEFAULT_HOP_LIMIT, ...rest } = config.agentConversations ?? {};
    const next = hopLimit === DEFAULT_HOP_LIMIT ? rest : { ...rest, hopLimit };
    if (Object.keys(next).length) config.agentConversations = next;
    else delete config.agentConversations;
    return diffSettings({ hopLimit: before }, { hopLimit });
  }, page);
}

async function saveProfile(c: Context) {
  const isAdd = c.req.method === "POST";
  const name = c.req.query("name");
  const input = c.req.method === "DELETE" ? undefined : await c.req.json<{ profile?: Record<string, unknown> }>().catch(() => null);
  return saveSettings(c, (settings) => {
    const profiles = [...settings.profiles ?? []];
    const index = isAdd ? profiles.length : profiles.findIndex((profile) => profile.name === name);
    if (index < 0) throw new ProfileNotFound();
    const previous = profiles[index];
    const next = c.req.method === "DELETE" ? undefined : updateProfile(input?.profile ?? {}, profiles, index);
    profiles.splice(index, 1, ...(next ? [next] : []));
    settings.profiles = profiles;
    return diffSettings({ profile: auditProfile(previous) }, { profile: auditProfile(next) });
  });
}

export function createAgentConversationsSettingsRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
}) {
  const routes = new Hono().basePath("/admin/agent-conversations");
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await deps.isSuperadmin(c)) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.use("*", deps.checkWriteOrigin);
  routes.get("/", (c) => c.json({ hopLimit: configuredHopLimit() }));
  routes.put("/", (c) => saveHopLimit(c, conversationsPage));
  return routes;
}

export function createSubagentsSettingsRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
  showsLocalClis: (c: Context) => Promise<boolean>;
  naturalConversations: (c: Context) => Promise<boolean>;
  listModels: ReturnType<typeof createModelAccess>["listModels"];
}) {
  const routes = new Hono().basePath("/admin/subagents");
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await deps.isSuperadmin(c)) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.use("*", deps.checkWriteOrigin);
  routes.get("/", async (c) => c.json(await readSettings(await deps.naturalConversations(c))));
  // The limit is a root setting, so it saves also while the subagents extension is off.
  routes.put("/hop-limit", (c) => saveHopLimit(c));
  routes.get("/models", async (c) => {
    const singleUserOnly = await deps.showsLocalClis(c);
    const [models, clis] = await Promise.all([deps.listModels({ singleUserOnly }), cliInstallStates()]);
    const installed = new Set<string>(SubagentRuntimeCliSchema.options
      .filter((cli) => clis[cli] === "installed")
      .map((cli) => cliRuntimes[cli]));
    return c.json(modelListResponse(models.filter(({ runtime }) => !runtime || singleUserOnly && installed.has(runtime))));
  });
  routes.put("/builtin-models", async (c) => {
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
    const enabled = body?.enabled;
    if (typeof enabled !== "boolean") return c.json({ error: "invalid_body" }, 400);
    return saveSettings(c, (settings) => {
      const before = settings.builtinModels !== false;
      if (enabled) delete settings.builtinModels;
      else settings.builtinModels = false;
      return diffSettings({ builtinModels: before }, { builtinModels: enabled });
    });
  });
  routes.on(["POST", "PUT", "DELETE"], "/profiles", saveProfile);
  return routes;
}
