import { HopLimitSchema, SubagentRuntimeCliSchema, SubagentRuntimeProfileSchema, type SettingsAuditChange, type SubagentRuntimeCli } from "@mage/shared";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { diffSettings } from "../audit/diff.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { getConfigPath } from "../config/index.js";
import { modelListResponse, type createModelAccess } from "../desktop/model-access.js";
import { ExtensionOperationBusyError, isExtensionLoaded } from "../extensions/registry.js";
import { readRuntimeStatuses } from "../extensions/runtime-status.js";
import { credentialedPiSubagentModels } from "../sdk/pi/subagent.js";
import { configuredHopLimit, DEFAULT_HOP_LIMIT } from "../durable/hop-limit.js";
import { createAdminSettingsRouter } from "./admin-routes.js";
import { readRawConfig, writeConfig, type ModelPicks, type Profile, type RawConfig, type Settings } from "./config-writer.js";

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

/** A row for each provider that has models or a saved pick. A saved model that is not in the list is gone. */
async function builtInModels(picks: ModelPicks = {}) {
  const names = new Map<string, Map<string, string>>();
  for (const { provider, model, name } of await credentialedPiSubagentModels()) {
    const models = names.get(provider) ?? new Map<string, string>();
    names.set(provider, models.set(model, name));
  }
  return [...new Set([...names.keys(), ...Object.keys(picks)])].map((provider) => {
    const pick = (model?: string) => {
      if (!model) return;
      const name = names.get(provider)?.get(model);
      return name === undefined ? { model, name: model, missing: true as const } : { model, name };
    };
    return { provider, fast: pick(picks[provider]?.fast), strong: pick(picks[provider]?.strong) };
  });
}

async function readSettings() {
  const { config } = await readRawConfig(getConfigPath());
  const subagents = config.extensions?.subagents;
  const available = isExtensionLoaded("subagents");
  const [builtin, clis] = await Promise.all([builtInModels(subagents?.modelPicks), cliInstallStates()]);
  return { available, builtinModels: subagents?.builtinModels !== false, profiles: subagents?.profiles ?? [], builtin, editablePicks: true, clis };
}

const ModelPickSchema = z.object({
  provider: z.string().min(1), tier: z.enum(["fast", "strong"]), model: z.string().min(1).nullable(),
});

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
async function saveHopLimit(c: Context) {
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
  }, conversationsPage);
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
  const routes = createAdminSettingsRouter("/admin/agent-conversations", (c) => deps.isSuperadmin(c), deps.checkWriteOrigin);
  routes.get("/", (c) => c.json({ hopLimit: configuredHopLimit() }));
  routes.put("/", (c) => saveHopLimit(c));
  return routes;
}

export function createSubagentsSettingsRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
  showsLocalClis: (c: Context) => Promise<boolean>;
  listModels: ReturnType<typeof createModelAccess>["listModels"];
}) {
  const routes = createAdminSettingsRouter("/admin/subagents", (c) => deps.isSuperadmin(c), deps.checkWriteOrigin);
  routes.get("/", async (c) => c.json(await readSettings()));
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
  routes.put("/model-picks", async (c) => {
    const body = ModelPickSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    const { provider, tier, model } = body.data;
    return saveSettings(c, (settings) => {
      const { [provider]: current, ...others } = settings.modelPicks ?? {};
      const { [tier]: before, ...entry } = current ?? {};
      const next = model === null ? entry : { ...entry, [tier]: model };
      const picks = Object.keys(next).length ? { ...others, [provider]: next } : others;
      if (Object.keys(picks).length) settings.modelPicks = picks;
      else delete settings.modelPicks;
      const field = `modelPicks.${provider}.${tier}`;
      return diffSettings({ [field]: before }, { [field]: model ?? undefined });
    });
  });
  routes.on(["POST", "PUT", "DELETE"], "/profiles", saveProfile);
  return routes;
}
