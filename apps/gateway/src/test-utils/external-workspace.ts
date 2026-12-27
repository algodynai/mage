import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Gives an agent of a test gateway a workspace outside the gateway home. The
 * store stays at `<home>/agents/<id>/durable`, as before an upgrade.
 */
export async function moveWorkspaceOut(home: string, id = "pilot") {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-workspace-")));
  const workspace = path.join(root, id);
  const inside = path.join(home, "agents", id);
  await fs.mkdir(workspace);
  for (const name of await fs.readdir(inside)) {
    if (name !== "durable") await fs.rename(path.join(inside, name), path.join(workspace, name));
  }
  const config = path.join(home, "mage.json");
  const raw = JSON.parse(await fs.readFile(config, "utf8")) as { agents: string[] };
  const agents = raw.agents.map((dir) => dir === inside ? workspace : dir);
  await fs.writeFile(config, JSON.stringify({ ...raw, agents }, null, 2));
  (await import("../config/index.js")).reloadConfig();
  await fs.rmdir(inside).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOTEMPTY") throw error;
  });
  return { workspace, remove: () => fs.rm(root, { recursive: true, force: true }) };
}
