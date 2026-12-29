import { Hono, type Context } from "hono";
import { z } from "zod";
import { getAgent } from "../config/index.js";
import type { DurableWeb } from "../durable/web.js";
import { canUseRooms } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { listOpenLoops, openLoopExchange, setOpenLoopHandled, type OpenLoopsInput } from "./open-loops.js";
import { questionCheckOn } from "./questions.js";
import { durableAgentEligible, durableModeEnabledFor } from "./resolve.js";

const handledBody = z.object({ id: z.string().min(1), at: z.number().int().nonnegative(), handled: z.boolean(), thread: z.string().min(1).optional() });

type OpenLoopDeps = {
  dataDir: string;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  getVisibleAgentIds(c: Context): Promise<string[]>;
};

/** What the list reads for one user of a request. */
export async function openLoopsInput(c: Context, deps: OpenLoopDeps, userId: string | undefined): Promise<OpenLoopsInput> {
  const { durableWeb: web, rooms } = c.env as { durableWeb: DurableWeb; rooms: RoomStore };
  return {
    dataDir: deps.dataDir,
    userId,
    agents: (await deps.getVisibleAgentIds(c)).map(getAgent).filter(durableAgentEligible),
    web,
    ...(canUseRooms(userId, deps.isMultiUser()) && { rooms }),
  };
}

export function createOpenLoopRoutes(deps: OpenLoopDeps): Hono {
  const routes = new Hono();

  /** `input` is absent when continuous-session mode is off for the user. */
  async function caller(c: Context): Promise<{ input?: OpenLoopsInput } | undefined> {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return;
    if (!await durableModeEnabledFor(userId)) return {};
    return { input: await openLoopsInput(c, deps, userId) };
  }

  routes.get("/me/open-loops", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ items: found.input ? await listOpenLoops(found.input) : [], questionCheck: questionCheckOn() });
  });
  routes.get("/me/open-loops/exchange", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    const exchange = found.input && await openLoopExchange(found.input, c.req.query("id") ?? "");
    return exchange ? c.json(exchange) : c.json({ error: "Not found" }, 404);
  });
  routes.put("/me/open-loops/handled", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    const body = handledBody.safeParse(await c.req.json().catch(() => null)).data;
    if (!body) return c.json({ error: "id, at and handled are required" }, 400);
    const { questions } = (c.env as { durableWeb: DurableWeb }).durableWeb;
    const user = found.input?.userId ?? "local";
    const done = found.input && await setOpenLoopHandled(found.input, body,
      (agentId) => questions.changed(agentId, user),
      (matches, handled) => questions.setHandled(user, matches, handled));
    return done ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });
  return routes;
}
