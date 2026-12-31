import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createProjectStore } from "./store.js";

/** Random bytes that the next ID calls get, to force a collision. Empty: real randomness. */
const nextRandom = vi.hoisted(() => [] as Buffer[]);
vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return { ...crypto, randomBytes: (size: number) => nextRandom.shift() ?? crypto.randomBytes(size) };
});

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "mage-projects-store-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const input = { title: "Pear Orchard!", leadAgentId: "project-lead", threadId: "t1", owner: "alice", machine: "local" };

it("keeps records and files over a new store and hides them from another owner", async () => {
  const project = await createProjectStore(dir).create(input, "Grow pears.");
  expect(project).toMatchObject({ ...input, status: "active", createdAt: expect.any(String) });
  expect(project.id).toMatch(/^pear-orchard-[a-z0-9]{6}$/);
  const store = createProjectStore(dir);
  expect(await store.list("alice")).toEqual([project]);
  expect(await store.memory("alice", project.id)).toEqual({ rules: [], notes: "Grow pears." });
  expect(await store.list("bob")).toEqual([]);
  for (const call of [
    () => store.get("bob", project.id), () => store.memory("bob", project.id),
    () => store.setArchived("bob", project.id, true), () => store.addRule("bob", project.id, "x"),
    () => store.removeRule("bob", project.id, "x"), () => store.setNotes("bob", project.id, "x"),
  ]) await expect(call()).rejects.toThrow("Project not found");
});

it("keeps each rule once, keeps parallel writes and refuses text over the limits", async () => {
  const store = createProjectStore(dir);
  const { id } = await store.create(input);
  await Promise.all(["One.", "Two.", "One."].map((rule) => store.addRule("alice", id, rule)));
  expect((await store.memory("alice", id)).rules).toEqual(["One.", "Two."]);
  expect((await store.removeRule("alice", id, "One.")).rules).toEqual(["Two."]);
  await expect(store.addRule("alice", id, "a\nb")).rejects.toThrow("one line");
  await expect(store.addRule("alice", id, "a".repeat(501))).rejects.toThrow("500");
  await expect(store.setNotes("alice", id, "a".repeat(8001))).rejects.toThrow("8000");
  expect(await store.setArchived("alice", id, true)).toMatchObject({ status: "archived" });
  expect((await store.memory("alice", id)).rules).toEqual(["Two."]);
});

it("never gives a new project the ID of an existing one", async () => {
  const store = createProjectStore(dir);
  nextRandom.push(Buffer.from("aaaaaa", "hex"), Buffer.from("aaaaaa", "hex"), Buffer.from("bbbbbb", "hex"));
  const first = await store.create(input, "Alice's notes.");
  const second = await store.create({ ...input, owner: "bob" }, "Bob's notes.");
  expect([first.id, second.id]).toEqual(["pear-orchard-aaaaaa", "pear-orchard-bbbbbb"]);
  expect((await store.memory("alice", first.id)).notes).toBe("Alice's notes.");
});

it("archives only the owner's record when two owners hold the same ID", async () => {
  const record = { ...input, id: "shared-aaaaaa", status: "active", createdAt: "2026-01-01T00:00:00.000Z" };
  await fs.writeFile(path.join(dir, "registry.json"), JSON.stringify([record, { ...record, owner: "bob" }]));
  const store = createProjectStore(dir);
  await store.setArchived("bob", record.id, true);
  expect(await store.get("alice", record.id)).toEqual(record);
  expect((await store.get("bob", record.id)).status).toBe("archived");
});

it("ignores a registry record whose ID is not a slug, and touches no file for it", async () => {
  const record = { ...input, status: "active", createdAt: "2026-01-01T00:00:00.000Z" };
  const store = createProjectStore(path.join(dir, "data"));
  await fs.mkdir(path.join(dir, "data"));
  await fs.writeFile(path.join(dir, "data", "registry.json"), JSON.stringify([{ ...record, id: "../outside" }]));
  expect(await store.list("alice")).toEqual([]);
  await expect(store.setNotes("alice", "../outside", "x")).rejects.toThrow("Project not found");
  expect(await fs.readdir(dir)).toEqual(["data"]);
});

it("refuses a project folder that is a symlink and leaves the outside files alone", async () => {
  const store = createProjectStore(path.join(dir, "data"));
  const { id } = await store.create(input, "Mine.");
  const outside = path.join(dir, "outside");
  await fs.rename(path.join(dir, "data", id), outside);
  await fs.symlink(outside, path.join(dir, "data", id));
  await expect(store.memory("alice", id)).rejects.toThrow("symlink");
  await expect(store.setNotes("alice", id, "Changed.")).rejects.toThrow("symlink");
  await expect(store.addRule("alice", id, "Changed.")).rejects.toThrow("symlink");
  expect(await fs.readFile(path.join(outside, "notes.md"), "utf8")).toBe("Mine.");
  expect(await fs.readFile(path.join(outside, "preferences.md"), "utf8")).toBe("");
});

it("refuses a memory file and a registry file that are symlinks", async () => {
  const store = createProjectStore(path.join(dir, "data"));
  const { id } = await store.create(input, "Mine.");
  for (const file of [path.join(dir, "data", id, "notes.md"), path.join(dir, "data", "registry.json")]) {
    const outside = path.join(dir, path.basename(file));
    await fs.rename(file, outside);
    await fs.symlink(outside, file);
    const before = await fs.readFile(outside, "utf8");
    await expect(store.memory("alice", id)).rejects.toThrow("symlink");
    await expect(store.setNotes("alice", id, "Changed.")).rejects.toThrow("symlink");
    expect(await fs.readFile(outside, "utf8")).toBe(before);
    await fs.rename(outside, file);
  }
});

it("refuses a data folder that is a symlink and leaves the outside folder alone", async () => {
  const outside = path.join(dir, "outside");
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(dir, "data"));
  const store = createProjectStore(path.join(dir, "data"));
  await expect(store.create(input, "Mine.")).rejects.toThrow("symlink");
  await expect(store.list("alice")).rejects.toThrow("symlink");
  expect(await fs.readdir(outside)).toEqual([]);
});

it("refuses to remove text that cannot be a rule", async () => {
  const store = createProjectStore(dir);
  const { id } = await store.create(input);
  await expect(store.removeRule("alice", id, "a\nb")).rejects.toThrow("one line");
  await expect(store.removeRule("alice", id, "a".repeat(501))).rejects.toThrow("500");
});

it("renames a project for its owner, with a name of 1 to 120 characters", async () => {
  const store = createProjectStore(dir);
  const { id } = await store.create(input);
  expect((await store.rename("alice", id, "  Plum Orchard  ")).title).toBe("Plum Orchard");
  expect((await createProjectStore(dir).get("alice", id)).title).toBe("Plum Orchard");
  expect((await store.rename("alice", id, "a".repeat(120))).title).toHaveLength(120);
  await expect(store.rename("alice", id, "a".repeat(121))).rejects.toMatchObject({
    userFacing: true, message: "A project name can have at most 120 characters.",
  });
  await expect(store.rename("alice", id, "  ")).rejects.toThrow("A project needs a name.");
  await expect(store.rename("bob", id, "Stolen")).rejects.toThrow("Project not found");
  expect((await store.get("alice", id)).title).toHaveLength(120);
});
