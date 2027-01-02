import { Hono, type Context } from "hono";
import { z } from "zod";
import { getAgent, loadConfig } from "../config/index.js";
import type { DurableWeb } from "../durable/web.js";
import { canUseRooms } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { personId, postAgentOpenLoop, withdrawOpenLoop, type PostingRun } from "./open-loop-post.js";
import { openLoopExchange, readLoops, setOpenLoopHandled, setOpenLoopRead, type OpenLoopsInput } from "./open-loops.js";
import { questionCheckOn } from "./questions.js";
import { durableAgentEligible, durableModeEnabledFor } from "./resolve.js";

const handledBody = z.object({ id: z.string().min(1), at: z.number().int().nonnegative(), handled: z.boolean(), thread: z.string().min(1).optional(), reply: z.boolean().optional() });
const readBody = z.object({ id: z.string().min(1), text: z.string(), read: z.boolean() });
const outsideBody = z.object({ agent: z.string(), person: z.unknown().optional() }).passthrough();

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

  /** A post or a withdraw outside a run: the account of the request is the person. */
  async function outsideRun(c: Context, call: typeof postAgentOpenLoop | typeof withdrawOpenLoop) {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    const body = outsideBody.safeParse(await c.req.json().catch(() => null)).data;
    if (!body) return c.json({ error: "agent is required" }, 400);
    const { agent: agentId, ...args } = body;
    const agent = (await openLoopsInput(c, deps, userId)).agents.find(({ id }) => id === agentId);
    if (!agent) return c.json({ error: "No agent that you can use has this ID." }, 404);
    const run: PostingRun = { agent, config: loadConfig(), userId };
    if (typeof args.person === "string") {
      const named = args.person.trim();
      const person = deps.isMultiUser() ? await personId(run, named) : named;
      if (person !== (deps.isMultiUser() ? userId : "local")) return c.json({ error: "Outside a run, an item goes to you only." }, 403);
    }
    try {
      return c.json(await call(run, args));
    } catch (error) {
      if ((error as { status?: unknown }).status !== 400) throw error;
      return c.json({ error: (error as Error).message }, 400);
    }
  }

  routes.post("/me/open-loops/posts", (c) => outsideRun(c, postAgentOpenLoop));
  routes.delete("/me/open-loops/posts", (c) => outsideRun(c, withdrawOpenLoop));
  routes.get("/me/open-loops", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ ...(found.input ? await readLoops(found.input) : { items: [], closed: [] }), questionCheck: questionCheckOn() });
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
  routes.put("/me/open-loops/read", async (c) => {
    const found = await caller(c);
    if (!found) return c.json({ error: "Unauthorized" }, 401);
    const body = readBody.safeParse(await c.req.json().catch(() => null)).data;
    if (!body) return c.json({ error: "id, text and read are required" }, 400);
    const { questions } = (c.env as { durableWeb: DurableWeb }).durableWeb;
    const done = found.input && await setOpenLoopRead(found.input, body,
      (agentId) => questions.changed(agentId, found.input!.userId ?? "local"));
    return done ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });
  return routes;
}
