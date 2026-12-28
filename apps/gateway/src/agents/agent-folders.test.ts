import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentConfigSchema } from "@mage/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { moveAgentFolders } from "./agent-folders.js";

let root: string;
let home: string;
let workspace: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-folders-")));
  home = path.join(root, "home");
  workspace = path.join(root, "orchard");
  await fs.mkdir(home);
  await fs.mkdir(workspace);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

function agent(id = "orchard", dir = workspace) {
  return AgentConfigSchema.parse({
    id, name: id, workspace: dir, model: { provider: "openai", model: "fixture" }, sandbox: { enabled: true },
  });
}

async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

const read = (file: string) => fs.readFile(file, "utf8");
const gone = (file: string) => expect(fs.lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
const old = (...parts: string[]) => path.join(home, "agents", "orchard", ...parts);
const errors = () => vi.spyOn(console, "error").mockImplementation(() => {});

it.each(["missing", "empty"])("moves data and uploads when the data folder in the workspace is %s", async (target) => {
  await write(old("data", "dashboards", "rows.html"), "rows");
  await write(old("uploads", "chat-1", "note.txt"), "pump schedule");
  // A Durable sandbox left an empty mount target behind in the old folder.
  await fs.mkdir(old("data", "human-chat"));
  if (target === "empty") await fs.mkdir(path.join(workspace, "data"));

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(workspace, "data", "dashboards", "rows.html"))).toBe("rows");
  expect(await read(path.join(home, "uploads", "orchard", "chat-1", "note.txt"))).toBe("pump schedule");
  await gone(old());
  await moveAgentFolders(home, [agent()]);
  expect(await read(path.join(workspace, "data", "dashboards", "rows.html"))).toBe("rows");
});

it("removes old folders without files and keeps the files of the workspace", async () => {
  await fs.mkdir(old("data", "human-chat"), { recursive: true });
  await fs.mkdir(old("uploads"));
  await write(path.join(workspace, "data", "human-chat", "long-mode.jsonl"), "review");

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(workspace, "data", "human-chat", "long-mode.jsonl"))).toBe("review");
  await gone(old());
});

it("changes nothing when both data folders have files, names both, and moves the other agents", async () => {
  const log = errors();
  await write(old("data", "a.db"), "old");
  await write(path.join(workspace, "data", "b.db"), "new");
  const other = path.join(root, "barn");
  await fs.mkdir(other);
  await write(path.join(home, "agents", "barn", "data", "c.db"), "barn");

  await moveAgentFolders(home, [agent(), agent("barn", other)]);

  expect(await fs.readdir(old("data"))).toEqual(["a.db"]);
  expect(await fs.readdir(path.join(workspace, "data"))).toEqual(["b.db"]);
  expect(String(log.mock.calls[0]?.[0])).toContain(old("data"));
  expect(String(log.mock.calls[0]?.[0])).toContain(path.join(workspace, "data"));
  expect(await read(path.join(other, "data", "c.db"))).toBe("barn");
});

it("leaves an agent whose agents/ folder is a link to its workspace as it is", async () => {
  await write(path.join(workspace, "data", "a.db"), "kept");
  await write(path.join(workspace, "uploads", "chat-1", "note.txt"), "note");
  await fs.mkdir(path.join(home, "agents"));
  await fs.symlink(workspace, old());

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(workspace, "data", "a.db"))).toBe("kept");
  expect(await read(path.join(workspace, "uploads", "chat-1", "note.txt"))).toBe("note");
  await gone(path.join(home, "uploads"));
});

it("leaves an old data folder that is the data folder of the workspace", async () => {
  await write(path.join(workspace, "data", "a.db"), "kept");
  await fs.mkdir(old(), { recursive: true });
  await fs.symlink(path.join(workspace, "data"), old("data"));

  await moveAgentFolders(home, [agent()]);

  expect((await fs.lstat(old("data"))).isSymbolicLink()).toBe(true);
  expect(await read(path.join(workspace, "data", "a.db"))).toBe("kept");
});

it.each(["old", "new"])("moves nothing when the %s data folder is a link to another place", async (side) => {
  const log = errors();
  const elsewhere = path.join(root, "elsewhere");
  await write(path.join(elsewhere, "x.db"), "elsewhere");
  await fs.mkdir(old(), { recursive: true });
  if (side === "old") await fs.symlink(elsewhere, old("data"));
  else {
    await write(old("data", "a.db"), "old");
    await fs.symlink(elsewhere, path.join(workspace, "data"));
  }

  await moveAgentFolders(home, [agent()]);

  expect(await fs.readdir(elsewhere)).toEqual(["x.db"]);
  expect((await fs.lstat(side === "old" ? old("data") : path.join(workspace, "data"))).isSymbolicLink()).toBe(true);
  expect(String(log.mock.calls[0]?.[0])).toContain(old("data"));
  expect(String(log.mock.calls[0]?.[0])).toContain(path.join(workspace, "data"));
});

it("moves nothing when the agents/ folder is a link to another workspace", async () => {
  const log = errors();
  const previous = path.join(root, "previous");
  await write(path.join(previous, "data", "a.db"), "previous");
  await write(path.join(previous, "uploads", "chat-1", "note.txt"), "note");
  await fs.mkdir(path.join(home, "agents"));
  await fs.symlink(previous, old());

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(previous, "data", "a.db"))).toBe("previous");
  expect(await read(path.join(previous, "uploads", "chat-1", "note.txt"))).toBe("note");
  await gone(path.join(workspace, "data"));
  expect(String(log.mock.calls[0]?.[0])).toContain(old());
  expect(String(log.mock.calls[0]?.[0])).toContain(workspace);
});

it("copies the data to a workspace on another volume", async () => {
  await write(old("data", "a.db"), "rows");
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation((from, to) => from === old("data") && to === path.join(workspace, "data")
    ? Promise.reject(Object.assign(new Error("cross-device link"), { code: "EXDEV" }))
    : rename(from, to));

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(workspace, "data", "a.db"))).toBe("rows");
  expect(await fs.readdir(workspace)).toEqual(["data"]);
  await gone(old());
});

it("keeps the previous folder when a file arrives during a copy to another volume", async () => {
  errors();
  await write(old("data", "a.db"), "rows");
  const rename = fs.rename.bind(fs);
  let retired = "";
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (from !== old("data")) return rename(from, to);
    if (to === path.join(workspace, "data")) throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    retired = String(to);
    await write(old("data", "late.db"), "late");
    return rename(from, to);
  });

  await moveAgentFolders(home, [agent()]);

  expect(await read(path.join(retired, "late.db"))).toBe("late");
  expect(await read(path.join(workspace, "data", "a.db"))).toBe("rows");
});

it("moves nothing for an agent without a sandbox", async () => {
  await write(old("data", "a.db"), "old");

  await moveAgentFolders(home, [{ ...agent(), sandbox: undefined }]);

  expect(await read(old("data", "a.db"))).toBe("old");
});
