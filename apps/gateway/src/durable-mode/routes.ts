import { Hono, type Context } from "hono";
import { mayUseLinks } from "../relay/link-trust.js";
import { FlipBusyError, setDurableMode } from "./flip.js";
import { DurableModeStore, durableModeTime } from "./store.js";
import { durableModeSync } from "./sync.js";

type DurableModeRouteDeps = {
  dataDir: string;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
};

export function createDurableModeRoutes(deps: DurableModeRouteDeps): Hono {
  const routes = new Hono();
  const storeFor = async (c: Context) => {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return null;
    return new DurableModeStore(deps.dataDir, userId);
  };
  routes.get("/me/durable-mode", async (c) => {
    const store = await storeFor(c);
    if (!store) return c.json({ error: "Unauthorized" }, 401);
    if (c.req.query("local") === "1" || !mayUseLinks(c)) return c.json(await store.read());
    const unsynced = await durableModeSync.reconcile(store);
    return c.json({ ...await store.read(), ...(unsynced.length ? { unsynced } : {}) });
  });
  routes.put("/me/durable-mode", async (c) => {
    const store = await storeFor(c);
    if (!store) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json().catch(() => null) as { enabled?: unknown; updatedAt?: unknown; threadsAsTabs?: unknown } | null;
    if (body?.enabled === undefined && body?.threadsAsTabs !== undefined) {
      if (typeof body.threadsAsTabs !== "boolean") return c.json({ error: "ThreadsAsTabs must be a boolean" }, 400);
      return c.json(await store.setThreadsAsTabs(body.threadsAsTabs));
    }
    if (typeof body?.enabled !== "boolean") return c.json({ error: "Enabled must be a boolean" }, 400);
    const { enabled, updatedAt } = body;
    if (updatedAt !== undefined && (typeof updatedAt !== "string" || durableModeTime(updatedAt) === -Infinity)) {
      return c.json({ error: "UpdatedAt must be a valid date string" }, 400);
    }
    let saved;
    try {
      saved = await setDurableMode(store, enabled, updatedAt);
    } catch (error) {
      if (error instanceof FlipBusyError) return c.json({ error: error.message }, 503);
      throw error;
    }
    if (updatedAt !== undefined || !mayUseLinks(c)) return c.json(saved);
    const unsynced = await durableModeSync.pushToLinks(saved);
    return c.json({ ...saved, ...(unsynced.length ? { unsynced } : {}) });
  });
  return routes;
}
