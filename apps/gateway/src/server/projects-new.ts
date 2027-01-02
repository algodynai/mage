// The routes of the New project form and of its folder picker. The person comes from the request only.
import {
  canChooseFolder, createProjectFor, newProjectOptions, newProjectRefusal, ProjectRefusal, projectLeadModelsFor,
  readPickerFolders, setProjectLeadModel,
} from "@mage/extension-projects";
import { LeadModelSchema } from "@mage/shared";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { loadConfig } from "../config/index.js";
import { durableModeEnabledFor } from "../durable-mode/resolve.js";
import { isExtensionLoaded } from "../extensions/registry.js";

const CreateSchema = z.object({
  title: z.string(), lead: z.string().min(1), folder: z.string().optional(), leadModel: LeadModelSchema.optional(),
}).strict();
const ChangeSchema = z.object({ leadModel: LeadModelSchema.nullable() }).strict();

/** What both addresses of the folder picker need. */
export type FolderDeps = {
  getUserId: (c: Context) => Promise<string | undefined>;
  /** True while an admin views the app as another person. */
  isImpersonating: (c: Context) => Promise<boolean>;
};

/** The answer of the folder picker, for both of its addresses. The caller checks the rule of its address. */
export async function answerFolders(c: Context, deps: FolderDeps) {
  c.header("Cache-Control", "no-store");
  if (await deps.isImpersonating(c)) {
    return c.json({ error: "You cannot choose folders while you view Mage as another person." }, 403);
  }
  const userId = await deps.getUserId(c);
  try {
    const query = { path: c.req.query("path"), search: c.req.query("search") };
    return c.json(await readPickerFolders(userId, query, c.req.raw.signal));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}

export function createProjectFormRoutes(deps: FolderDeps & { checkWriteOrigin: MiddlewareHandler }) {
  const routes = new Hono();

  /** The account of the request, or the refusal for it. A single-user gateway needs no account. */
  async function person(c: Context): Promise<{ userId: string | undefined } | Response> {
    const userId = await deps.getUserId(c);
    if (isExtensionLoaded("multiUser") && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    if (!isExtensionLoaded("projects")) return c.json({ error: "not_found" }, 404);
    const refusal = await newProjectRefusal(userId);
    if (refusal) return c.json({ error: refusal }, 403);
    // A project is a private thread, which needs Natural conversations.
    if (!await durableModeEnabledFor(userId)) {
      return c.json({ error: "Turn on Natural conversations on this gateway to start a project." }, 403);
    }
    return { userId };
  }

  routes.get("/projects/folders", async (c) => {
    const userId = await deps.getUserId(c);
    if (isExtensionLoaded("multiUser") && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    if (!isExtensionLoaded("projects")) return c.json({ error: "not_found" }, 404);
    if (!await canChooseFolder(loadConfig(), userId)) return c.json({ error: "You cannot choose folders on this gateway." }, 403);
    return answerFolders(c, deps);
  });

  /** The person of a request about the lead setting. A project is a private thread, so the account must be real. */
  async function member(c: Context): Promise<{ userId: string | undefined } | Response> {
    const userId = await deps.getUserId(c);
    if (isExtensionLoaded("multiUser") && (!userId || userId === "local")) return c.json({ error: "Unauthorized" }, 401);
    if (!isExtensionLoaded("projects")) return c.json({ error: "not_found" }, 404);
    return { userId };
  }
  const refused = (c: Context, error: unknown) => c.json(
    { error: error instanceof Error ? error.message : String(error) },
    error instanceof ProjectRefusal ? error.status : 400,
  );

  routes.get("/projects/models", async (c) => {
    c.header("Cache-Control", "no-store");
    const found = await member(c);
    if (found instanceof Response) return found;
    try {
      return c.json(await projectLeadModelsFor(found.userId, c.req.query("lead") ?? ""));
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.patch("/projects/:id", deps.checkWriteOrigin, async (c) => {
    const found = await member(c);
    if (found instanceof Response) return found;
    const body = ChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Send the model setting of the lead, or null to remove it." }, 400);
    try {
      return c.json(await setProjectLeadModel(found.userId, c.req.param("id"), body.data.leadModel));
    } catch (error) {
      return refused(c, error);
    }
  });

  routes.get("/projects/new", async (c) => {
    const found = await person(c);
    return found instanceof Response ? found : c.json(await newProjectOptions(found.userId));
  });

  routes.post("/projects", deps.checkWriteOrigin, async (c) => {
    const found = await person(c);
    if (found instanceof Response) return found;
    const body = CreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Send a title, a lead and, when you want one, a folder." }, 400);
    try {
      return c.json(await createProjectFor(found.userId, body.data));
    } catch (error) {
      if (error instanceof z.ZodError) return c.json({ error: "Give a name of 1 to 120 characters." }, 400);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  return routes;
}
