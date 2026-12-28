import { Hono, type Context } from "hono";
import { getAgent } from "../config/index.js";
import type { DurableWeb } from "../durable/web.js";
import { isDeviceRequest } from "../remote-access/gate.js";
import { canUseRooms } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { listOpenLoops, openLoopExchange, type OpenLoopsInput } from "./open-loops.js";
import { durableAgentEligible, durableModeEnabledFor } from "./resolve.js";

export function createOpenLoopRoutes(deps: {
  dataDir: string;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  getVisibleAgentIds(c: Context): Promise<string[]>;
}): Hono {
  const routes = new Hono();

  /** `input` is absent when continuous-session mode is off for the user. */
  async function caller(c: Context): Promise<{ input?: OpenLoopsInput } | undefined> {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return;
    if (!await durableModeEnabledFor(userId)) return {};
    const { durableWeb: web, rooms } = c.env as { durableWeb: DurableWeb; rooms: RoomStore };
    return { input: {
      dataDir: deps.dataDir,
      userId,
      agents: (await deps.getVisibleAgentIds(c)).map(getAgent).filter(durableAgentEligible),
      web,
      ...(canUseRooms(userId, deps.isMultiUser()) && { rooms }),
      mayOpenRoom: (roomId) => !isDeviceRequest(c) || !rooms.hasBorrowedAgent(roomId),
    } };
  }

  routes.get("/me/open-loops", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ items: found.input ? await listOpenLoops(found.input) : [] });
  });
  routes.get("/me/open-loops/exchange", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    const exchange = found.input && await openLoopExchange(found.input, c.req.query("id") ?? "");
    return exchange ? c.json(exchange) : c.json({ error: "Not found" }, 404);
  });
  return routes;
}
