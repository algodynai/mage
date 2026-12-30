import { Hono, type Context } from "hono";
import { logError } from "../logging.js";
import { mayUseLinks } from "../relay/link-trust.js";
import { applySave, placeItems, storedKeys, visibleArrangement, type VisibleItem } from "./sidebar-arrangement.js";
import { SidebarOrderStore, sidebarArrangementSchema, type StoredArrangement } from "./sidebar-order-store.js";
import { sidebarOrderSync } from "./sidebar-order-sync.js";

/** The owner of one kind of item. It alone says what a person can see of that kind. */
export type SidebarKind = {
  kind: string;
  list(c: Context, stored: string[]): Promise<{
    /** What this person can see now, in list order. */
    items: VisibleItem[];
    /** Stored keys to remove for good. */
    gone?: string[];
  }>;
};

export function createSidebarArrangementRoutes(deps: {
  dataDir: string;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  /** When one read finds new items of several kinds, they go to the top in this order. */
  kinds: SidebarKind[];
}): Hono {
  const routes = new Hono();

  async function listItems(c: Context, stored: string[]) {
    // An owner that fails hides only its own keys.
    const lists = await Promise.all(deps.kinds.map(async ({ kind, list }) => {
      try {
        return await list(c, stored.filter((key) => key.startsWith(kind + "/")));
      } catch (error) {
        logError("Could not list sidebar items", error, { kind });
        return { items: [] };
      }
    }));
    return { visible: lists.flatMap(({ items }) => items), gone: new Set(lists.flatMap((list) => "gone" in list ? list.gone ?? [] : [])) };
  }

  function answer(saved: StoredArrangement, visible: VisibleItem[]) {
    return { ...visibleArrangement(saved, new Set(visible.map(({ key }) => key))), updatedAt: saved.updatedAt };
  }

  routes.on(["GET", "PUT"], "/me/sidebar-arrangement", async (c) => {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    const store = new SidebarOrderStore(deps.dataDir, userId);
    const trusted = mayUseLinks(c);
    if (c.req.method === "GET") {
      // Both wait for linked gateways, so they run at the same time.
      const reconciled = trusted ? sidebarOrderSync.reconcile(store) : undefined;
      for (let attempt = 1; ; attempt++) {
        const before = await store.readArrangement();
        const [{ visible, gone }] = await Promise.all([listItems(c, storedKeys(before)), reconciled]);
        let stale = false;
        // A change during the wait can make the lists wrong, so they are made again.
        const saved = await store.updateArrangement((current, updatedAt) => {
          stale = JSON.stringify({ ...current, updatedAt }) !== JSON.stringify(before);
          return stale ? current : placeItems(current, visible, gone);
        });
        // A file that never rests keeps its content. The next read places and removes.
        if (!stale || attempt === 3) return c.json(answer(saved, visible));
      }
    }
    const body = sidebarArrangementSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "items and pinned must contain non-empty strings, and groups must contain valid IDs, names, and items" }, 400);
    const saved = await store.updateArrangement((current) => applySave(current, body.data), new Date().toISOString());
    if (trusted) await sidebarOrderSync.pushToLinks(await store.read());
    return c.json(answer(saved, (await listItems(c, storedKeys(saved))).visible));
  });
  return routes;
}
