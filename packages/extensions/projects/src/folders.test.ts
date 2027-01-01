// ALG-1295: the workspace module seam of the issue's "Testing Decisions" (accepted by Pom on 2026-12-31).
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { localSystem, readFolder, readPickerStart, searchFolders, type FolderSystem } from "./workspace.js";

let root: string;
let home: string;
let system: FolderSystem;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-folders-")));
  home = path.join(root, "home");
  await fs.mkdir(home);
  system = { ...localSystem(), platform: "linux", home, drives: [path.join(root, "drives")], protected: [] };
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const make = (...folders: string[]) => Promise.all(folders.map((folder) => fs.mkdir(path.join(home, folder), { recursive: true })));
const init = (folder: string) => execFileSync("git", ["init", "-q", "-b", "main", path.join(home, folder)]);

it("lists folders and folder links by name, without hidden ones and files, and marks Git repos", async () => {
  await make("code/zeta", "code/alpha", "code/.secret", "elsewhere");
  init("code/zeta");
  await fs.writeFile(path.join(home, "code", "notes.txt"), "");
  await fs.symlink(path.join(home, "elsewhere"), path.join(home, "code", "link"));

  expect(await readFolder("~/code", {}, system)).toEqual({ path: "~/code", found: true, folders: [
    { path: "~/code/alpha" }, { path: "~/code/link" }, { path: "~/code/zeta", git: true },
  ] });
  expect((await readFolder("~", {}, system)).folders.map((folder) => folder.path)).toEqual(["~/code", "~/elsewhere"]);
  expect((await readFolder(path.join(home, "code", "alpha"), {}, system)).path).toBe("~/code/alpha");
  expect(await readFolder("~/nothing/here", {}, system)).toEqual({ path: "~/nothing/here", found: false, folders: [] });
  await expect(readFolder("code", {}, system)).rejects.toThrow("absolute path or start with ~/");
});

it("shows Home as ~ also when Home is behind a link, and cuts a list at 1,000", async () => {
  await make(...Array.from({ length: 1001 }, (_, index) => `many/f${String(index).padStart(4, "0")}`));
  await fs.symlink(home, path.join(root, "door"));
  const linked = { ...system, home: path.join(root, "door") };

  const listed = await readFolder(path.join(home, "many"), {}, linked);
  expect([listed.path, listed.cut, listed.folders.length, listed.folders.at(-1)!.path])
    .toEqual(["~/many", true, 1000, "~/many/f0999"]);
});

it("tells the Git facts of the folder, also of a repo around it, and the project that works there", async () => {
  await make("repo/src", "plain");
  init("repo");
  await fs.symlink(path.join(home, "repo"), path.join(home, "door"));
  const facts = { projects: [{ title: "Design QA", dir: path.join(home, "repo") }] };

  expect(await readFolder("~/repo", facts, system)).toMatchObject({ git: { branch: "main" }, project: "Design QA" });
  expect(await readFolder("~/door", facts, system)).toMatchObject({ project: "Design QA" });
  const inner = await readFolder("~/repo/src", facts, system);
  expect([inner.git, inner.project]).toEqual([{ branch: "main" }, undefined]);
  const plain = await readFolder("~/plain", facts, system);
  expect([plain.git, plain.project]).toEqual([undefined, undefined]);
  execFileSync("git", ["-C", path.join(home, "repo"), "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "one", "--allow-empty"]);
  execFileSync("git", ["-C", path.join(home, "repo"), "checkout", "-q", "--detach"]);
  expect((await readFolder("~/repo", {}, system)).git).toEqual({});
});

const hang = async () => {
  const reader = path.join(root, "never.js");
  await fs.writeFile(reader, "process.on('message', () => {});\n");
  return reader;
};

it("says why a folder has no list, and ends at the deadline when the child never answers", async () => {
  await make("Documents/old", "shut");
  await fs.chmod(path.join(home, "shut"), 0);
  try {
    const mac = { ...system, platform: "darwin" as const, protected: [path.join(home, "Documents")] };
    expect(await readFolder("~/shut", {}, mac)).toEqual({ path: "~/shut", found: true, folders: [], problem: "permission" });

    const stuck = { ...mac, reader: await hang(), deadlineMs: 300 };
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 20);
    const started = Date.now();
    expect(await readFolder("~/Documents/old", {}, stuck))
      .toEqual({ path: "~/Documents/old", found: true, folders: [], problem: "macos" });
    clearInterval(ticker);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(ticks).toBeGreaterThan(5);
    expect((await readFolder("~/shut", {}, stuck)).problem).toBe("timeout");

    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 50);
    const cancelled = Date.now();
    await readFolder("~/shut", {}, { ...stuck, deadlineMs: 30_000 }, cancel.signal);
    expect(Date.now() - cancelled).toBeLessThan(2000);
  } finally {
    await fs.chmod(path.join(home, "shut"), 0o755);
  }
});

it("gives Home and the drives, and at most four recent folders that a person can choose", async () => {
  await make("a", "b", "c", "d", "e", ".hidden/x", "agent", "lead");
  init("a");
  await fs.mkdir(path.join(root, "drives", "Archive"), { recursive: true });
  await fs.symlink("/", path.join(root, "drives", "Macintosh HD"));
  await fs.symlink(path.join(home, "a"), path.join(home, "a-link"));
  const at = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const entry = (dir: string, minute: number, more: object = {}) =>
    ({ dir: path.resolve(home, dir), at: at(minute), ...more });
  const recent = [
    entry("gone", 59), entry(".hidden/x", 58), entry("agent", 57), entry(".", 56), entry("/", 55),
    entry(path.join(root, "drives", "Archive"), 54),
    entry("a-link", 50, { by: "Pia" }), entry("a", 49, { by: "older" }),
    entry("lead", 48, { by: "Orchard", ifWorkspace: path.join(home, "b") }), entry("c", 47), entry("d", 46), entry("e", 45),
  ];
  const workspaces = [path.join(home, "agent"), path.join(home, "lead")];

  expect(await readPickerStart({ recent, workspaces }, system)).toEqual({
    recent: [
      { path: "~/a", git: true, by: "Pia", at: at(50) },
      { path: "~/b", by: "Orchard", at: at(48) },
      { path: "~/c", at: at(47) },
      { path: "~/d", at: at(46) },
    ],
    places: [{ path: "~" }, { path: path.join(root, "drives", "Archive") }],
  });
});

const paths = (answer: { folders: { path: string }[] }) => answer.folders.map((folder) => folder.path);

it("finds folders by a part of the name, best first, and stays out of hidden, linked and protected folders", async () => {
  await make("x/y/Billing", "code/old-bill", "code/bill-repo", "code/bill-a", ".hidden/bill", "node_modules/bill",
    "Documents/bill-doc", "far/billet");
  init("code/bill-repo");
  await fs.mkdir(path.join(root, "outside", "bill-out"), { recursive: true });
  await fs.symlink(path.join(root, "outside"), path.join(home, "code", "door"));
  await fs.mkdir(path.join(root, "drives", "bill-drive"), { recursive: true });
  const mac = { ...system, platform: "darwin" as const, protected: [path.join(home, "Documents")] };

  const all = await searchFolders("BILL", undefined, mac);
  // Names that start with the text first, then Git repos, then shorter paths.
  expect(paths(all)).toEqual(["~/code/bill-repo", "~/far/billet", "~/code/bill-a", "~/x/y/Billing", "~/code/old-bill"]);
  expect(all.folders[0]).toEqual({ path: "~/code/bill-repo", git: true });
  expect(all.cut).toBeUndefined();
  expect(paths(await searchFolders("bill", "~/x", mac))[0]).toBe("~/x/y/Billing");
  expect(paths(await searchFolders("bill", "~/Documents", mac))[0]).toBe("~/Documents/bill-doc");
  expect(paths(await searchFolders("bill", path.join(root, "outside"), mac))[0]).toBe(path.join(root, "outside", "bill-out"));
  expect(paths(await searchFolders("home", undefined, mac))).toEqual([]);
});

it("gives at most 50, and says when the search stopped early", async () => {
  await make(...Array.from({ length: 60 }, (_, index) => `many/pear-${index}`));
  expect((await searchFolders("pear", undefined, system)).folders).toHaveLength(50);
  expect(await searchFolders("pear", undefined, { ...system, searchMs: 0 })).toMatchObject({ cut: true });
});

it("looks for no .git inside a protected folder or a drive from a list", async () => {
  await make("Documents", "open", "links");
  init("Documents");
  init("open");
  await fs.mkdir(path.join(root, "drives", "Archive", ".git"), { recursive: true });
  await fs.symlink(path.join(home, "Documents"), path.join(home, "links", "docs"));
  const mac = { ...system, platform: "darwin" as const, protected: [path.join(home, "Documents")] };

  expect((await readFolder("~", {}, mac)).folders).toEqual([{ path: "~/Documents" }, { path: "~/links" }, { path: "~/open", git: true }]);
  expect((await readFolder("~/links", {}, mac)).folders).toEqual([{ path: "~/links/docs" }]);
  expect((await readFolder(path.join(root, "drives"), {}, mac)).folders).toEqual([{ path: path.join(root, "drives", "Archive") }]);
});

it("shows Home as ~ from what the child resolved, so the gateway reads nothing of Home itself", async () => {
  const reader = path.join(root, "resolved.js");
  await fs.writeFile(reader, `process.on('message', () => {
    process.send({ part: 'home', home: '/real/home' });
    process.send({ part: 'matches', matches: [{ path: '/real/home/bill', below: false, starts: true, git: false }] });
    process.send({ part: 'done' });
  });\n`);
  expect(await searchFolders("bill", undefined, { ...system, reader })).toEqual({ folders: [{ path: "~/bill" }] });
});

it("stays out of protected folders when Home is behind a link", async () => {
  await make("Documents/bill-doc", "bill");
  await fs.symlink(home, path.join(root, "door"));
  const door = path.join(root, "door");
  const mac = { ...system, platform: "darwin" as const, home: door, protected: [path.join(door, "Documents")] };
  expect(paths(await searchFolders("bill", undefined, mac))).toEqual(["~/bill"]);
});

it("looks for no .git in a protected folder that a link to Home shows", async () => {
  await make("Documents", "open");
  init("Documents");
  init("open");
  await fs.symlink(home, path.join(home, "alias"));
  const mac = { ...system, platform: "darwin" as const, protected: [path.join(home, "Documents")] };
  expect((await readFolder("~/alias", {}, mac)).folders)
    .toEqual([{ path: "~/alias/alias" }, { path: "~/alias/Documents" }, { path: "~/alias/open", git: true }]);
});

it("shows Home as ~ in the list of its parent", async () => {
  expect((await readFolder(root, {}, system)).folders).toEqual([{ path: "~" }]);
});
