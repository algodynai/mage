import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkProjectFolder } from "./project-folder.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A gateway data folder and two agent workspaces, one of them outside it. */
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "project-folder-")));
  roots.push(root);
  const dataDir = path.join(root, "home");
  const outside = path.join(root, "elsewhere", "workspace");
  const free = path.join(root, "orchard");
  for (const dir of [path.join(dataDir, "agents", "pilot"), outside, free]) fs.mkdirSync(dir, { recursive: true });
  return { root, dataDir, outside, free, check: (folder: string) => checkProjectFolder(folder, { dataDir, workspaces: [outside] }) };
}

it("returns the real path of a free folder, also when the folder does not exist yet", () => {
  const { root, free, check } = fixture();
  fs.symlinkSync(free, path.join(root, "link"));
  expect(check(free)).toBe(free);
  expect(check(path.join(root, "link", "new", "deeper"))).toBe(path.join(free, "new", "deeper"));
});

it("refuses a folder that is the same as, inside or around the data folder or a workspace, also through a symlink", () => {
  const { root, dataDir, outside, check } = fixture();
  fs.symlinkSync(dataDir, path.join(root, "alias"));
  for (const folder of [
    dataDir, path.join(dataDir, "agents", "pilot"), path.join(dataDir, "new"), outside, path.join(outside, "data"),
    path.join(root, "elsewhere"), root, "/", path.join(root, "alias"), path.join(root, "alias", "new"),
  ]) {
    expect(() => check(folder), folder).toThrow("overlaps the data of Mage or the workspace of an agent");
  }
});

it("refuses a path that Docker would read as more than one mount option", () => {
  const { root, check } = fixture();
  for (const name of ['a,source=/etc', 'a"b', "a\nb"]) {
    expect(() => check(path.join(root, name)), name).toThrow("comma, quote or line break");
  }
});
