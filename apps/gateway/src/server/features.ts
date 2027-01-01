import path from "node:path";
import { checkProjects, InvalidProjectsError } from "@mage/extension-orchestrator";
import { countActiveProjects } from "@mage/extension-projects";
import { getScheduler, hasSchedulerContext } from "@mage/extension-scheduler";
import type { GatewayConfig, SettingsAuditChange } from "@mage/shared";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { diffSettings } from "../audit/diff.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { CONFIG_DIR, loadConfig } from "../config/index.js";
import { durableModeEnabledFor } from "../durable-mode/resolve.js";
import { agentConversationsOn } from "../durable/hop-limit.js";
import { notifySidebarChanged } from "../extensions/sidebar.js";
import { logWarn } from "../logging.js";
import { applyFailed, createAdminSettingsRouter } from "./admin-routes.js";
import { writeConfig } from "./config-writer.js";
import { readLangfuse, saveLangfuse } from "./features-langfuse.js";
import { readMultiUserFeature } from "./multi-user-setup.js";

/** A feature of this gateway that an owner can turn on or off. The state comes from the config. */
const features = {
  scheduler: {
    isOn: (config: GatewayConfig) => config.extensions?.scheduler?.enabled !== false,
    async counts() {
      // The scheduler stays loaded while it is off, so the counts do not change.
      const jobs = hasSchedulerContext() ? (await getScheduler().list()).filter((job) => job.enabled) : [];
      return { jobs: jobs.length, agents: new Set(jobs.map((job) => job.agentId)).size };
    },
  },
  subagents: {
    // Without a key: on for a single user, off for multi-user, as in the extension registry.
    isOn: ({ extensions }: GatewayConfig) =>
      extensions?.subagents ? extensions.subagents.enabled !== false : !extensions?.multiUser?.enabled,
    counts: async () => ({}),
  },
  projects: {
    isOn: (config: GatewayConfig) => (config.extensions?.projects as { enabled?: boolean } | undefined)?.enabled === true,
    async counts(userId: string | undefined) {
      const projects = await countActiveProjects(path.join(CONFIG_DIR, "extensions", "projects")).catch((error: unknown) => {
        logWarn("Cannot read the Projects registry.", { reason: error instanceof Error ? error.message : String(error) });
        return 0;
      });
      const naturalConversations = await durableModeEnabledFor(userId).catch((error: unknown) => {
        logWarn("Cannot read the Natural conversations setting.", { reason: error instanceof Error ? error.message : String(error) });
        return false;
      });
      return { projects, naturalConversations };
    },
  },
  agentConversations: {
    isOn: () => agentConversationsOn(),
    counts: async () => ({}),
  },
};

type FeatureId = keyof typeof features;
const isFeatureId = (id: string): id is FeatureId => Object.hasOwn(features, id);

async function readFeature(id: FeatureId, userId?: string) {
  return { state: features[id].isOn(loadConfig()) ? "on" : "off", ...await features[id].counts(userId) };
}

/** The orchestrator has settings, so it can also be `needs_setup`. */
function orchestratorSettings(config: GatewayConfig) {
  const saved = config.extensions?.orchestrator;
  const projects = saved?.projects ?? [];
  const isOn = saved !== undefined && saved.enabled !== false;
  return { isOn, projects, concurrency: saved?.concurrency?.global ?? 3 };
}

function readOrchestrator() {
  const { isOn, projects, concurrency } = orchestratorSettings(loadConfig());
  const state = isOn ? "on" : projects.length ? "off" : "needs_setup";
  return { state, projects: projects.length, settings: { projects, concurrency } };
}

const OrchestratorBody = z.object({
  enabled: z.boolean().optional(),
  settings: z.object({
    projects: z.array(z.string()).nullish(),
    concurrency: z.number().int().positive().nullish(),
  }).strict().optional(),
}).strict();

class NeedsSetup extends Error {}

/** Run one change of `mage.json`, record it, and answer with the new state. */
async function applyFeature(c: Context, id: string, change: Parameters<typeof writeConfig>[0],
  changes: () => SettingsAuditChange[], read: () => unknown) {
  try {
    const actor = await getAuditActor(c);
    await writeConfig(change);
    recordSettingsChange({ ...actor, actorUserId: actor.actorUserId ?? "local", action: "features.update",
      targetType: "feature", targetId: id, changes: changes() });
    return c.json(await read());
  } catch (error) {
    if (error instanceof NeedsSetup) return c.json({ error: "needs_setup" }, 400);
    if (error instanceof InvalidProjectsError) return c.json({ error: "invalid_projects", issues: error.issues }, 400);
    return applyFailed(c, error);
  }
}

async function saveOrchestrator(c: Context) {
  const body = OrchestratorBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  const { enabled, settings } = body.data;
  const folders = settings?.projects?.map((folder) => folder.trim()).filter(Boolean) ?? [];
  let changes: SettingsAuditChange[] = [];
  return applyFeature(c, "orchestrator", async (config) => {
    const { isOn, ...before } = orchestratorSettings(loadConfig());
    const after = {
      projects: folders.length ? folders : before.projects,
      concurrency: settings?.concurrency ?? before.concurrency,
    };
    if (enabled && !after.projects.length) throw new NeedsSetup();
    if (folders.length || enabled && !isOn) await checkProjects({ paths: after.projects, dataDir: CONFIG_DIR });
    const saved = config.extensions?.orchestrator;
    config.extensions = { ...config.extensions, orchestrator: {
      ...saved,
      ...(folders.length ? { projects: folders } : {}),
      ...(settings?.concurrency ? { concurrency: { ...saved?.concurrency, global: settings.concurrency } } : {}),
      enabled: enabled ?? isOn,
    } };
    changes = diffSettings({ enabled: isOn, ...before }, { enabled: enabled ?? isOn, ...after });
  }, () => changes, readOrchestrator);
}

async function saveFeature(c: Context, getUserId: (c: Context) => Promise<string | undefined>) {
  const id = c.req.param("id") ?? "";
  if (id === "orchestrator") return saveOrchestrator(c);
  if (!isFeatureId(id)) return c.notFound();
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
  const enabled = body?.enabled;
  if (typeof enabled !== "boolean") return c.json({ error: "invalid_body" }, 400);
  let before = enabled;
  return applyFeature(c, id, (config) => {
    before = features[id].isOn(loadConfig());
    // Agent Conversations is a core extension, so its setting is a root key.
    if (id === "agentConversations") config.agentConversations = { ...config.agentConversations, enabled };
    else config.extensions = { ...config.extensions, [id]: { ...config.extensions?.[id], enabled } };
  }, () => diffSettings({ enabled: before }, { enabled }), async () => {
    if (id === "projects" && before !== enabled) notifySidebarChanged();
    return readFeature(id, id === "projects" ? await getUserId(c) : undefined);
  });
}

export function createFeaturesRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
  getUserId: (c: Context) => Promise<string | undefined>;
}) {
  const routes = createAdminSettingsRouter("/admin/features", (c) => deps.isSuperadmin(c), deps.checkWriteOrigin);
  routes.get("/", async (c) => {
    const multiUser = await readMultiUserFeature();
    return c.json({ scheduler: await readFeature("scheduler"), subagents: await readFeature("subagents"),
      projects: await readFeature("projects", await deps.getUserId(c)),
      agentConversations: await readFeature("agentConversations"), orchestrator: readOrchestrator(), langfuse: readLangfuse(),
      // The names of linked gateways are linked-gateway data.
      multiUser });
  });
  routes.put("/langfuse", saveLangfuse);
  routes.put("/:id", (c) => saveFeature(c, deps.getUserId));
  return routes;
}
