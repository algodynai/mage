import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";
import { backupRoute, feed, post, restore, takeBackup } from "../test-utils/durable-backup.js";
import { moveWorkspaceOut } from "../test-utils/external-workspace.js";

const spare = { id: "spare", model: { provider: "faux", model: "fixture" } };
const spareFeed = "/api/agents/spare/feed";
const missing = { code: "ENOENT" };
const said = ["Count the seedlings.", "The seedlings are ready."];
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;

const inHome = (gateway: Gateway, ...names: string[]) => path.join(gateway.home, "agents", "pilot", ...names);
const count = async (gateway: Gateway) =>
  expect((await gateway.send("local", said[0], { clientSendId: "count" })).status).toBe(202);
const texts = async (gateway: Gateway, route?: string) => (await feed(gateway, route)).map(({ text }) => text);

async function gitStatus(workspace: string) {
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", workspace, ...args]);
  await git("init", "--quiet");
  return (await git("status", "--porcelain", "--untracked-files=all")).stdout;
}

it("writes a new chat into an external workspace, and git does not list the store", async () => {
  const gateway = await startDurableTestGateway();
  const external = await moveWorkspaceOut(gateway.home);
  try {
    await gateway.restart();
    await count(gateway);
    await expect(fs.stat(path.join(external.workspace, "durable", "agent.sqlite"))).resolves.toBeDefined();
    await expect(fs.lstat(inHome(gateway))).rejects.toMatchObject(missing);
    expect(await gitStatus(external.workspace)).toContain("agent.yaml");
    expect(await gitStatus(external.workspace)).not.toContain("durable");
  } finally {
    await gateway.close();
    await external.remove();
  }
}, 20_000);

it("moves existing stores on the first start, also for an inactive agent, and keeps the history", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [spare] });
  const external: Awaited<ReturnType<typeof moveWorkspaceOut>>[] = [];
  try {
    await count(gateway);
    gateway.script("Catalogue recorded.");
    expect((await gateway.request("local", "/api/agents/spare/messages", post({
      message: "Keep the catalogue.", clientSendId: "catalogue",
    }))).status).toBe(202);
    await vi.waitFor(async () => expect((await feed(gateway, spareFeed)).at(-1)?.role).toBe("assistant"));

    await gateway.restart(undefined, async () => {
      external.push(await moveWorkspaceOut(gateway.home), await moveWorkspaceOut(gateway.home, "spare"));
      // Only the start pass opens the store of an inactive agent.
      gateway.setSingleAgentMode("pilot");
    });
    for (const { workspace } of external) {
      await expect(fs.stat(path.join(workspace, "durable", "agent.sqlite"))).resolves.toBeDefined();
    }
    for (const id of ["pilot", "spare"]) {
      await expect(fs.lstat(path.join(gateway.home, "agents", id))).rejects.toMatchObject(missing);
    }
    expect(await texts(gateway)).toEqual(said);
    expect(await gitStatus(external[0].workspace)).not.toContain("durable");

    gateway.setSingleAgentMode(null);
    await gateway.restart();
    expect(await texts(gateway)).toEqual(said);
    expect(await texts(gateway, spareFeed)).toEqual(["Keep the catalogue.", "Catalogue recorded."]);
  } finally {
    await gateway.close();
    for (const workspace of external) await workspace.remove();
  }
}, 30_000);

it("changes neither store when both locations hold one, names both, and serves other agents", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [spare] });
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => {
      external = await moveWorkspaceOut(gateway.home);
      await fs.mkdir(path.join(external.workspace, "durable"));
      await fs.writeFile(path.join(external.workspace, "durable", "agent.sqlite"), "other store");
    });
    const before = await fs.readFile(inHome(gateway, "durable", "agent.sqlite"));
    const both = [inHome(gateway, "durable"), path.join(external!.workspace, "durable")];

    gateway.script("Catalogue recorded.");
    expect((await gateway.request("local", "/api/agents/spare/messages", post({
      message: "Keep the catalogue.", clientSendId: "catalogue",
    }))).status).toBe(202);
    await vi.waitFor(async () => expect((await feed(gateway, spareFeed)).at(-1)?.role).toBe("assistant"));
    expect((await gateway.request("local", "/api/me/agent-activity")).status).toBe(200);

    const deleted = await gateway.request("local", "/api/agents/pilot", { method: "DELETE" });
    expect(deleted.status).toBe(409);
    const { message } = await deleted.json() as { message: string };
    for (const folder of both) expect(message).toContain(folder);
    expect((await gateway.request("local", backupRoute, { method: "POST" })).status).not.toBe(200);
    expect(await fs.readFile(inHome(gateway, "durable", "agent.sqlite"))).toEqual(before);
    expect(await fs.readFile(path.join(external!.workspace, "durable", "agent.sqlite"), "utf8")).toBe("other store");

    // The operator fixes the folders. No restart is necessary.
    await fs.rm(path.join(external!.workspace, "durable"), { recursive: true });
    expect(await texts(gateway)).toEqual(said);
  } finally {
    await gateway.close();
    await external?.remove();
  }
}, 30_000);

it("keeps the store in place when the agent folder is a link to the workspace", async () => {
  const gateway = await startDurableTestGateway();
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => {
      const store = await fs.stat(inHome(gateway, "durable", "agent.sqlite"));
      external = await moveWorkspaceOut(gateway.home);
      await fs.rename(inHome(gateway, "durable"), path.join(external.workspace, "durable"));
      await fs.rmdir(inHome(gateway));
      await fs.symlink(external.workspace, inHome(gateway));
      expect((await fs.stat(inHome(gateway, "durable", "agent.sqlite"))).ino).toBe(store.ino);
    });
    expect(await texts(gateway)).toEqual(said);
    expect((await fs.lstat(inHome(gateway))).isSymbolicLink()).toBe(true);
  } finally {
    await gateway.close();
    await external?.remove();
  }
}, 20_000);

// Each state that a stopped move to another volume can leave behind.
it.each([
  "a move to another volume", "only the moving folder", "a partial copy", "a completed copy",
])("completes %s on the next start with all chats", async (state) => {
  const gateway = await startDurableTestGateway();
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  const rename = fs.rename.bind(fs);
  const crossVolume = vi.spyOn(fs, "rename");
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => {
      external = await moveWorkspaceOut(gateway.home);
      const old = inHome(gateway, "durable");
      const moving = old + ".moving";
      const target = path.join(external.workspace, "durable");
      if (state === "a move to another volume") {
        crossVolume.mockImplementation((from, to) => from === old && to === target
          ? Promise.reject(Object.assign(new Error("cross-device link"), { code: "EXDEV" }))
          : rename(from, to));
        return;
      }
      await fs.rename(old, moving);
      if (state === "only the moving folder") return;
      await fs.mkdir(target);
      if (state === "a partial copy") {
        await fs.writeFile(path.join(target, "agent.sqlite.moving"), "half");
        await fs.writeFile(path.join(target, "agent.sqlite-wal"), "half");
      } else {
        await fs.cp(moving, target, { recursive: true });
      }
    });
    expect(await texts(gateway)).toEqual(said);
    expect((await fs.readdir(path.join(external!.workspace, "durable"))).filter((name) => name.endsWith(".moving"))).toEqual([]);
    await expect(fs.lstat(inHome(gateway))).rejects.toMatchObject(missing);
  } finally {
    crossVolume.mockRestore();
    await gateway.close();
    await external?.remove();
  }
}, 20_000);

it("backs up an external workspace and restores it, also from a backup with the old layout", async () => {
  const gateway = await startDurableTestGateway();
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  try {
    await count(gateway);
    // Before the move, so this backup has the old layout.
    const { root: oldBackup } = await takeBackup(gateway);
    await gateway.restart(undefined, async () => {
      external = await moveWorkspaceOut(gateway.home);
      // Restore before the first start of the new version.
      await restore(gateway.home, oldBackup);
    });
    expect(await texts(gateway)).toEqual(said);
    await expect(fs.lstat(inHome(gateway))).rejects.toMatchObject(missing);

    const { root, manifest } = await takeBackup(gateway);
    expect(manifest.agents).toEqual([{ id: "pilot", store: "agents/pilot/durable/agent.sqlite" }]);
    gateway.script("Mint delivered.");
    expect((await gateway.send("local", "Mint inventory.", { clientSendId: "mint" })).status).toBe(202);
    await gateway.restart(undefined, async () => { await restore(gateway.home, root); });
    expect(await texts(gateway)).toEqual(said);
    const store = path.join(external!.workspace, "durable");
    expect(await fs.readdir(store)).toContainEqual(expect.stringMatching(/^agent\.sqlite\.pre-restore-/));
    expect((await fs.readdir(store)).filter((name) => name.includes(".restore-"))).toEqual([]);
    expect(await gitStatus(external!.workspace)).not.toContain("durable");
  } finally {
    await gateway.close();
    await external?.remove();
  }
}, 40_000);

it("rolls back a restore that stopped while it replaced an external store", async () => {
  const gateway = await startDurableTestGateway();
  const external = await moveWorkspaceOut(gateway.home);
  try {
    await gateway.restart();
    await count(gateway);
    const { root } = await takeBackup(gateway);
    gateway.script("Mint delivered.");
    expect((await gateway.send("local", "Mint inventory.", { clientSendId: "mint" })).status).toBe(202);
    const latest = [...said, "Mint inventory.", "Mint delivered."];

    await gateway.restart(undefined, async () => {
      const { restoreHome } = await import("../durable-mode/restore.js");
      const rename = fs.rename.bind(fs);
      let stopped = false;
      // The process stops right after the current store moved aside: no rename works after that.
      const crash = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (stopped) throw new Error("stopped");
        await rename(from, to);
        stopped = String(from) === path.join(external.workspace, "durable", "agent.sqlite");
      });
      try {
        await expect(restoreHome(gateway.home, root)).rejects.toThrow("stopped");
      } finally {
        crash.mockRestore();
      }
      await expect(fs.stat(path.join(external.workspace, "durable", "agent.sqlite"))).rejects.toMatchObject(missing);
      // The next run rolls back first, then refuses this folder, which is not a backup.
      await expect(restoreHome(gateway.home, external.workspace)).rejects.toThrow("Incomplete backup");
    });
    expect(await texts(gateway)).toEqual(latest);
  } finally {
    await gateway.close();
    await external.remove();
  }
}, 30_000);

it("returns a trashed agent with its chats, from an old entry and after an unfinished move", async () => {
  const gateway = await startDurableTestGateway({ additionalAgents: [spare] });
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => { external = await moveWorkspaceOut(gateway.home); });
    const store = path.join(external!.workspace, "durable");
    // The delete completes a move that is still unfinished.
    await gateway.restart();
    await fs.mkdir(inHome(gateway), { recursive: true });
    await fs.cp(store, inHome(gateway, "durable.moving"), { recursive: true });
    await fs.rm(path.join(store, "agent.sqlite"));
    const deleted = await gateway.request("local", "/api/agents/pilot", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const { entry } = await deleted.json() as { entry: string };
    const archived = path.join(gateway.home, "trash", "agents", entry);
    await expect(fs.stat(path.join(archived, "workspace", "durable", "agent.sqlite"))).resolves.toBeDefined();

    // The same entry in the layout of the old version.
    await fs.mkdir(path.join(archived, "data"));
    await fs.rename(path.join(archived, "workspace", "durable"), path.join(archived, "data", "durable"));
    const manifest = path.join(archived, "manifest.json");
    await fs.writeFile(manifest, JSON.stringify({ ...JSON.parse(await fs.readFile(manifest, "utf8")), externalDurable: true }));
    const config = path.join(gateway.home, "mage.json");
    const raw = JSON.parse(await fs.readFile(config, "utf8")) as { agents: string[] };
    const { restoreTrashedAgent } = await import("../agent-management/trash.js");
    // This test uses explicit rules without a trash record, so the operator adds the rule first.
    await fs.writeFile(config, JSON.stringify({ ...raw, agents: [...raw.agents, external!.workspace] }));
    await restoreTrashedAgent(gateway.home, entry);
    (await import("../config/index.js")).reloadConfig();
    await gateway.restart();
    expect(await texts(gateway)).toEqual(said);
    await expect(fs.stat(path.join(store, "agent.sqlite"))).resolves.toBeDefined();
    await expect(fs.lstat(inHome(gateway))).rejects.toMatchObject(missing);
  } finally {
    await gateway.close();
    await external?.remove();
  }
}, 30_000);

it("finishes an unfinished move when the workspace is back in the gateway home", async () => {
  const gateway = await startDurableTestGateway();
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => {
      await fs.rename(inHome(gateway, "durable"), inHome(gateway, "durable.moving"));
    });
    expect(await texts(gateway)).toEqual(said);
    await expect(fs.lstat(inHome(gateway, "durable.moving"))).rejects.toMatchObject(missing);
  } finally {
    await gateway.close();
  }
}, 20_000);

it.each(["a broken link", "another store"])("keeps the moving folder when the place of the database holds %s", async (other) => {
  const gateway = await startDurableTestGateway({ additionalAgents: [spare] });
  let external: Awaited<ReturnType<typeof moveWorkspaceOut>> | undefined;
  try {
    await count(gateway);
    await gateway.restart(undefined, async () => {
      external = await moveWorkspaceOut(gateway.home);
      await fs.rename(inHome(gateway, "durable"), inHome(gateway, "durable.moving"));
      await fs.mkdir(path.join(external.workspace, "durable"));
      const database = path.join(external.workspace, "durable", "agent.sqlite");
      await (other === "a broken link" ? fs.symlink("nowhere", database) : fs.writeFile(database, "other store"));
    });
    await expect(fs.stat(inHome(gateway, "durable.moving", "agent.sqlite"))).resolves.toBeDefined();
    await fs.rm(path.join(external!.workspace, "durable"), { recursive: true });
    expect(await texts(gateway)).toEqual(said);
  } finally {
    await gateway.close();
    await external?.remove();
  }
}, 20_000);
