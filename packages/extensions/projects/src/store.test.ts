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

const task = (id: string) => ({
  id, title: "Pick the pears", status: "todo" as const,
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
});
const addTask = (store: ReturnType<typeof createProjectStore>, id: string, owner = "alice") =>
  store.changeTasks(owner, id, async (tasks, newId) => {
    const added = task(newId());
    return { tasks: [...tasks, added], result: added.id };
  });

it("keeps the tasks over a new store, never uses an ID again and hides them from another owner", async () => {
  const store = createProjectStore(dir);
  const { id } = await store.create(input);
  expect(await store.tasks("alice", id)).toEqual([]);
  const first = await addTask(store, id);
  const second = await addTask(store, id);
  expect(await createProjectStore(dir).tasks("alice", id)).toEqual([task(first), task(second)]);
  await store.changeTasks("alice", id, async (tasks) => ({ tasks: tasks.filter((item) => item.id !== second), result: null }));
  const third = await addTask(createProjectStore(dir), id);
  expect(new Set([first, second, third]).size).toBe(3);
  await expect(store.tasks("bob", id)).rejects.toThrow("Project not found");
  await expect(addTask(store, id, "bob")).rejects.toThrow("Project not found");
});

it("refuses a broken or symlinked task file of one project only", async () => {
  const store = createProjectStore(dir);
  const broken = await store.create(input);
  const fine = await store.create(input);
  const file = path.join(dir, broken.id, "tasks.json");
  for (const text of ["not json", "{}", JSON.stringify({ next: 2, tasks: [{ id: "t1" }] })]) {
    await fs.writeFile(file, text);
    await expect(store.tasks("alice", broken.id)).rejects.toThrow("tasks.json of this project is broken");
    await expect(addTask(store, broken.id)).rejects.toThrow("tasks.json of this project is broken");
    expect(await fs.readFile(file, "utf8")).toBe(text);
  }
  expect(await store.tasks("alice", fine.id)).toEqual([]);
  expect(await store.list("alice")).toHaveLength(2);
  await fs.rm(file);
  await fs.symlink(path.join(dir, "registry.json"), file);
  await expect(store.tasks("alice", broken.id)).rejects.toThrow("symlink");
});

it("keeps one key of 32 bytes for the board, readable only by the gateway", async () => {
  const [first, second] = await Promise.all([createProjectStore(dir).boardKey(), createProjectStore(dir).boardKey()]);
  expect(first).toHaveLength(32);
  expect(second).toEqual(first);
  expect(await createProjectStore(dir).boardKey()).toEqual(first);
  expect((await fs.stat(path.join(dir, "board.key"))).mode & 0o777).toBe(0o600);
  await fs.rm(path.join(dir, "board.key"));
  await fs.symlink(path.join(dir, "elsewhere"), path.join(dir, "board.key"));
  await expect(createProjectStore(dir).boardKey()).rejects.toThrow("symlink");
});

it("saves the newest rule with its time, and forgets it when the rule goes", async () => {
  const store = createProjectStore(dir);
  const { id } = await store.create(input);
  const before = new Date().toISOString();
  await store.addRule("alice", id, "One PR per area.");
  const { newRule } = await createProjectStore(dir).get("alice", id);
  expect(newRule).toMatchObject({ text: "One PR per area." });
  expect(newRule!.addedAt >= before).toBe(true);
  // A rule that is there already is not new.
  await store.addRule("alice", id, "Keep PRs small.");
  await store.addRule("alice", id, "One PR per area.");
  expect((await store.get("alice", id)).newRule!.text).toBe("Keep PRs small.");
  await store.removeRule("alice", id, "Keep PRs small.");
  expect(await store.get("alice", id)).not.toHaveProperty("newRule");
});
