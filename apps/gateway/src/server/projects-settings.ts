import os from "node:os";
import path from "node:path";
import { LevelSchema, prepareProjectsFolder, projectSettings } from "@mage/extension-projects";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { diffSettings } from "../audit/diff.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { CONFIG_DIR, loadConfig, resolveWorkspaceDir } from "../config/index.js";
import { ExtensionOperationBusyError, isExtensionLoaded } from "../extensions/registry.js";
import { notifySidebarChanged } from "../extensions/sidebar.js";
import { createAdminSettingsRouter } from "./admin-routes.js";
import { writeConfig } from "./config-writer.js";
import { answerFolders, type FolderDeps } from "./projects-new.js";

const ChangeSchema = z.object({ use: LevelSchema, chooseFolder: LevelSchema, projectsFolder: z.string().trim().min(1) })
  .partial().strict().refine((change) => Object.keys(change).length > 0);

/** The settings of the page, with the folder also in a short form for the screen. */
function readSettings() {
  const settings = projectSettings(loadConfig());
  const folder = settings.projectsFolder;
  const home = os.homedir();
  return folder === undefined ? settings : {
    ...settings,
    projectsFolderShort: folder === home || folder.startsWith(home + path.sep) ? "~" + folder.slice(home.length) : folder,
  };
}

async function saveSettings(c: Context) {
  const body = ChangeSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  const change = { ...body.data };
  if (change.projectsFolder !== undefined) {
    // Before anything is written. The same roots as at the create of a project.
    try {
      change.projectsFolder = await prepareProjectsFolder(change.projectsFolder, {
        dataDir: CONFIG_DIR,
        workspaces: loadConfig().agents.map((agent) => resolveWorkspaceDir(agent.workspace)),
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
  try {
    const actor = await getAuditActor(c);
    // Read under the lock of the writer, so two saves at once do not see the same old values.
    let before!: ReturnType<typeof projectSettings>;
    await writeConfig((config) => {
      before = projectSettings(loadConfig());
      config.extensions = { ...config.extensions, projects: { ...config.extensions?.projects, ...change } };
    });
    const changes = diffSettings(
      Object.fromEntries(Object.keys(change).map((key) => [key, before[key as keyof typeof change]])),
      change,
    );
    if (changes.length) {
      recordSettingsChange({ ...actor, actorUserId: actor.actorUserId ?? "local", action: "projects.update",
        targetType: "projects", changes });
    }
    // Project rows and New project go or come back at once, for each person.
    if ((["use", "chooseFolder", "projectsFolder"] as const).some((key) => change[key] !== undefined && change[key] !== before[key])) {
      notifySidebarChanged();
    }
    return c.json(readSettings());
  } catch (error) {
    if (error instanceof ExtensionOperationBusyError) return c.json({ error: error.message }, 409);
    return c.json({ error: "Could not save the Projects settings." }, 500);
  }
}

export function createProjectsSettingsRoutes(deps: FolderDeps & {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
}) {
  const routes = createAdminSettingsRouter("/admin/projects", (c) => deps.isSuperadmin(c), deps.checkWriteOrigin);
  routes.use("*", async (c, next) => {
    // A single user passes the superadmin check, so the routes also need a multi-user gateway.
    if (!isExtensionLoaded("multiUser") || !isExtensionLoaded("projects")) return c.json({ error: "not_found" }, 404);
    await next();
  });
  routes.get("/", (c) => c.json(readSettings()));
  // The folder picker for the Projects folder. A superadmin can save any path, also when nobody can choose a folder.
  routes.get("/folders", (c) => answerFolders(c, deps));
  routes.put("/", (c) => saveSettings(c));
  return routes;
}
