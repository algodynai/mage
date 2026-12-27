import { getScheduler, hasSchedulerContext } from "@mage/extension-scheduler";
import type { GatewayConfig } from "@mage/shared";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { loadConfig } from "../config/index.js";
import { writeConfig } from "./subagents-settings.js";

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
};

type FeatureId = keyof typeof features;
const isFeatureId = (id: string): id is FeatureId => Object.hasOwn(features, id);

async function readFeature(id: FeatureId) {
  return { state: features[id].isOn(loadConfig()) ? "on" : "off", ...await features[id].counts() };
}

async function saveFeature(c: Context) {
  const id = c.req.param("id") ?? "";
  if (!isFeatureId(id)) return c.notFound();
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
  const enabled = body?.enabled;
  if (typeof enabled !== "boolean") return c.json({ error: "invalid_body" }, 400);
  try {
    const actor = await getAuditActor(c);
    let before = enabled;
    await writeConfig((config) => {
      before = features[id].isOn(loadConfig());
      config.extensions = { ...config.extensions, [id]: { ...config.extensions?.[id], enabled } };
    });
    recordSettingsChange({ ...actor, actorUserId: actor.actorUserId ?? "local", action: "features.update",
      targetType: "feature", targetId: id, changes: [{ field: "enabled", before, after: enabled }] });
    return c.json(await readFeature(id));
  } catch (error) {
    return c.json({ error: "apply_failed", message: error instanceof Error ? error.message : String(error) }, 500);
  }
}

export function createFeaturesRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
}) {
  const routes = new Hono().basePath("/admin/features");
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await deps.isSuperadmin(c)) return c.json({ error: "forbidden" }, 403);
    await next();
  });
  routes.use("*", deps.checkWriteOrigin);
  routes.get("/", async (c) => c.json({ scheduler: await readFeature("scheduler"), subagents: await readFeature("subagents") }));
  routes.put("/:id", saveFeature);
  return routes;
}
