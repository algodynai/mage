import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { makeProjectFolder, prepareFolder, readRepoUrl } from "./workspace.js";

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

it("makes <user>/<project> folders, and never takes a folder that exists or that a record names", async () => {
  const projects = await fs.realpath(root);
  const at = (...parts: string[]) => path.join(projects, ...parts);
  const records: { owner: string; projectDir: string; folderMade?: boolean }[] = [];
  const make = async (owner: string, user: string, project: string) => {
    const folder = await makeProjectFolder(projects, { user, project }, owner, records);
    records.push({ owner, projectDir: folder.dir, folderMade: true });
    return folder;
  };
  await fs.mkdir(at("maria"));
  expect((await make("one", "María", "Pricing page")).dir).toBe(at("maria-2", "pricing-page"));
  // The user folder of the earlier projects stays, also after a change of the name of the person.
  expect((await make("one", "Maria Silva", "Pricing page")).dir).toBe(at("maria-2", "pricing-page-2"));
  // A removed project folder that a record still names is not used again.
  await fs.rmdir(at("maria-2", "pricing-page"));
  expect((await make("one", "Maria", "Pricing page")).dir).toBe(at("maria-2", "pricing-page-3"));
  // A removed user folder that another person then got by name is not shared.
  await fs.rm(at("maria-2"), { recursive: true });
  expect((await make("two", "Maria", "Kiln")).dir).toBe(at("maria-3", "kiln"));
  expect((await make("one", "Maria", "Kiln")).dir).toBe(at("maria-2", "kiln"));
  expect((await make("three", "!!", "??")).dir).toBe(at("user", "project"));
});

it("removes the new folders of a create that failed, and keeps the earlier ones", async () => {
  const projects = await fs.realpath(root);
  const first = await makeProjectFolder(projects, { user: "maria", project: "Kiln" }, "one", []);
  const records = [{ owner: "one", projectDir: first.dir, folderMade: true }];
  const second = await makeProjectFolder(projects, { user: "maria", project: "Shed" }, "one", records);
  await second.remove();
  expect(await fs.readdir(path.join(projects, "maria"))).toEqual(["kiln"]);
  await first.remove();
  expect(await fs.readdir(projects)).toEqual([]);
});
