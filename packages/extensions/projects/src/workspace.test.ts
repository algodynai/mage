import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareFolder, readRepoUrl } from "./workspace.js";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "mage-projects-ws-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it("creates a missing folder and refuses a relative path or a file", async () => {
  const folder = path.join(root, "a", "b");
  expect(await prepareFolder("local", folder)).toBe(path.join(await fs.realpath(root), "a", "b"));
  expect((await fs.stat(folder)).isDirectory()).toBe(true);
  await expect(prepareFolder("local", "a/b")).rejects.toThrow("absolute path or start with ~/");
  await fs.writeFile(path.join(root, "file"), "");
  await expect(prepareFolder("local", path.join(root, "file"))).rejects.toThrow("is a file");
});

it("refuses another machine before any file access", async () => {
  const folder = path.join(root, "never");
  await expect(prepareFolder("other", folder)).rejects.toThrow('Machine "other" is not supported');
  await expect(readRepoUrl("other", root)).rejects.toThrow('Machine "other" is not supported');
  await expect(fs.stat(folder)).rejects.toThrow("ENOENT");
});

it("reads the origin address without credentials, and nothing without git", async () => {
  expect(await readRepoUrl("local", root)).toBeUndefined();
  execFileSync("git", ["init", "-q", root]);
  expect(await readRepoUrl("local", root)).toBeUndefined();
  const origin = (url: string) => execFileSync("git", ["-C", root, "config", "remote.origin.url", url]);
  for (const [url, expected] of [
    ["https://name:secret@host/repo.git", "https://host/repo.git"],
    ["ssh://git:secret@host/repo.git", "ssh://git@host/repo.git"],
    ["git@host:team/repo.git", "git@host:team/repo.git"],
  ]) {
    origin(url!);
    expect(await readRepoUrl("local", root)).toBe(expected);
  }
});
