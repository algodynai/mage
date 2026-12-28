import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DurableStoreConflictError, durableStorePath, prepareDurableStore } from "./store-path.js";

describe("recovery of an unfinished move that has a WAL file", () => {
  let home: string;
  let moving: string;
  let workspace: string;
  let store: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "mage-store-path-"));
    moving = path.join(home, "agents", "pilot", "durable.moving");
    workspace = path.join(home, "workspace");
    store = durableStorePath(workspace);
    await fs.mkdir(moving, { recursive: true });
    await fs.mkdir(path.dirname(store), { recursive: true });
    await fs.writeFile(path.join(moving, "agent.sqlite"), "database");
    await fs.writeFile(path.join(moving, "agent.sqlite-wal"), "writes");
    await fs.writeFile(store, "database");
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it.each([["missing", undefined], ["different", "other"]])("keeps the moving folder when the WAL at the destination is %s", async (_, wal) => {
    if (wal) await fs.writeFile(store + "-wal", wal);

    await expect(prepareDurableStore(home, { id: "pilot", workspace })).rejects.toBeInstanceOf(DurableStoreConflictError);

    await expect(fs.readFile(path.join(moving, "agent.sqlite-wal"), "utf8")).resolves.toBe("writes");
  });

  it("removes the moving folder when the database and the WAL are both copied", async () => {
    await fs.writeFile(store + "-wal", "writes");

    await prepareDurableStore(home, { id: "pilot", workspace });

    await expect(fs.lstat(moving)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
