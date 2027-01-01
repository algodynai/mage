// The child process that does all folder reads of the folder picker. A read that hangs keeps only this process busy,
// and the parent kills it at its deadline. It sends each finished part. It imports only Node modules, so that it runs
// from source without a loader.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

/** The folder of an active project of the person, with its title. */
export type ProjectFolder = { title: string; dir: string };
/** A folder that a run or a project of the person used. `ifWorkspace` counts when `dir` is the workspace of an agent. */
export type RecentCandidate = { dir: string; at: string; by?: string; ifWorkspace?: string };
/** The folders that a person cannot choose, and how macOS protects some. */
export type ReaderSystem = { platform: NodeJS.Platform; home: string; drives: string[]; protected: string[] };
export type ReaderRequest =
  | { kind: "folder"; system: ReaderSystem; folder: string; projects: ProjectFolder[] }
  | { kind: "start"; system: ReaderSystem; recent: RecentCandidate[]; workspaces: string[] }
  | { kind: "search"; system: ReaderSystem; text: string; from?: string; searchMs: number };
export type Match = { path: string; below: boolean; starts: boolean; git: boolean };
export type ReaderPart =
  | { part: "home"; home: string }
  | { part: "list"; names: string[]; cut: boolean }
  | { part: "missing" }
  | { part: "denied"; code: string }
  | { part: "git-row"; name: string }
  | { part: "git"; branch?: string }
  | { part: "project"; title: string }
  | { part: "recent"; index: number; path: string; git?: true; blocked?: true }
  | { part: "drive"; path: string; git?: true }
  | { part: "matches"; matches: Match[] }
  | { part: "cut" }
  | { part: "done" };

const run = promisify(execFile);
const MAX_ROWS = 1000;
const send = (part: ReaderPart) => { process.send!(part); };
const hasGit = (folder: string) => fs.access(path.join(folder, ".git")).then(() => true, () => false);

const realOf = (folder: string) => fs.realpath(folder).catch(() => undefined);

/** A repo around the folder counts too. */
async function gitFacts(folder: string) {
  const git = (...args: string[]) => run("git", ["-C", folder, ...args], { timeout: 4000 })
    .then(({ stdout }) => stdout.trim(), () => "");
  if (await git("rev-parse", "--is-inside-work-tree") !== "true") return;
  const branch = await git("symbolic-ref", "--short", "-q", "HEAD");
  send({ part: "git", ...(branch && { branch }) });
}

async function projectOf(folder: string, projects: ProjectFolder[]) {
  const real = await realOf(folder);
  await Promise.all(projects.map(async ({ title, dir }) => {
    if (real && await realOf(dir) === real) send({ part: "project", title });
  }));
}

/** True when a row is, or is a link into, a folder that macOS protects. It reads nothing inside the target. */
async function guardedRow(row: string, system: ReaderSystem, drives: string[]) {
  const target = await fs.readlink(row).then((link) => path.resolve(path.dirname(row), link), () => row);
  return isProtected(target, system, drives);
}

async function listFolder(folder: string, system: ReaderSystem) {
  let entries;
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EACCES" || code === "EPERM") return send({ part: "denied", code });
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    return send({ part: "missing" });
  }
  const names = (await Promise.all(entries.filter((entry) => !entry.name.startsWith(".")).map(async (entry) => {
    if (entry.isDirectory()) return [entry.name];
    if (!entry.isSymbolicLink()) return [];
    const stat = await fs.stat(path.join(folder, entry.name)).catch(() => undefined);
    return stat?.isDirectory() ? [entry.name] : [];
  }))).flat().sort((a, b) => a.localeCompare(b));
  const listed = names.slice(0, MAX_ROWS);
  send({ part: "list", names: listed, cut: names.length > MAX_ROWS });
  const drives = await drivesOf(system.drives);
  await Promise.all(listed.map(async (name) => {
    const row = path.join(folder, name);
    if (await guardedRow(row, system, drives)) return;
    // A link above the row can also lead into a protected folder.
    const real = await realOf(row);
    if (real && !isProtected(real, system, drives) && await hasGit(real)) send({ part: "git-row", name });
  }));
}

const within = (folder: string, parent: string) => folder === parent || folder.startsWith(parent.replace(/\/?$/, path.sep));

/** The drives: the folders that hold them can be missing. A link is not a drive. */
async function drivesOf(parents: string[]): Promise<string[]> {
  const found = await Promise.all(parents.map(async (parent) => {
    const entries = await fs.readdir(parent, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name));
  }));
  return found.flat().sort((a, b) => a.localeCompare(b));
}

/** macOS asks the person before the first read inside one of these. */
const isProtected = (folder: string, system: ReaderSystem, drives: string[]) =>
  system.protected.some((root) => within(folder, root)) || (system.platform === "darwin" && drives.some((drive) => within(folder, drive)));

async function places(system: ReaderSystem, drives: string[]) {
  await Promise.all(drives.map(async (drive) => {
    // No read inside a drive on macOS.
    const git = system.platform !== "darwin" && await hasGit(drive);
    send({ part: "drive", path: drive, ...(git && { git: true as const }) });
  }));
}

async function recentFolders({ system, recent, workspaces }: Extract<ReaderRequest, { kind: "start" }>, drives: string[]) {
  const { home } = system;
  const taken = new Set(await Promise.all(workspaces.map(async (folder) => await realOf(folder) ?? folder)));
  const hidden = (folder: string) => (within(folder, home) ? folder.slice(home.length) : folder)
    .split(path.sep).some((part) => part.startsWith("."));
  const choosable = (folder: string) => folder !== home && folder !== "/" && !drives.includes(folder) && !hidden(folder);

  await Promise.all(recent.map(async ({ dir, ifWorkspace }, index) => {
    try {
      let real = await fs.realpath(dir);
      if (taken.has(real)) {
        if (!ifWorkspace) return;
        real = await fs.realpath(ifWorkspace);
      }
      if (taken.has(real) || !choosable(real) || !(await fs.stat(real)).isDirectory()) return;
      const git = !system.protected.includes(real) && await hasGit(real);
      send({ part: "recent", index, path: real, ...(git && { git: true as const }) });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // It is there, but Mage cannot read it.
      if ((code === "EACCES" || code === "EPERM") && choosable(dir)) send({ part: "recent", index, path: dir, blocked: true });
    }
  }));
}

/** Walks level by level, first from `from` and then from Home. It follows no links. */
async function search({ system, text, from, searchMs }: Extract<ReaderRequest, { kind: "search" }>) {
  const end = Date.now() + searchMs;
  const { home } = system;
  const drives = await drivesOf(system.drives);
  const wanted = text.toLowerCase();
  const walked = new Set<string>();

  async function walk(root: string, below: boolean) {
    // Only a search from inside a protected folder goes into it.
    const mayEnter = isProtected(root, system, drives);
    let level = [root];
    while (level.length) {
      const next: string[] = [];
      let at = 0;
      const worker = async () => {
        while (at < level.length && Date.now() < end) {
          const folder = level[at++]!;
          if (walked.has(folder)) continue;
          walked.add(folder);
          const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
          const matches = await Promise.all(entries.flatMap((entry) => {
            const { name } = entry;
            if (!entry.isDirectory() || name.startsWith(".") || name === "node_modules") return [];
            const child = path.join(folder, name);
            const guarded = isProtected(child, system, drives);
            if (!guarded || mayEnter) next.push(child);
            const lower = name.toLowerCase();
            if (!lower.includes(wanted) || child === home || drives.includes(child)) return [];
            return [(async () => ({
              path: child, below, starts: lower.startsWith(wanted), git: !guarded && await hasGit(child),
            }))()];
          }));
          if (matches.length) send({ part: "matches", matches });
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      if (Date.now() >= end) return;
      level = next;
    }
  }

  const walks = async () => {
    const start = from === undefined ? undefined : await realOf(from);
    if (start) await walk(start, true);
    await walk(home, false);
  };
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([walks(), new Promise<void>((resolve) => { timer = setTimeout(resolve, searchMs); })]);
  clearTimeout(timer);
  if (Date.now() >= end) send({ part: "cut" });
}

/** Resolves Home once, here in the child, and tells the gateway. */
async function resolveHome(request: ReaderRequest): Promise<ReaderRequest> {
  const { system } = request;
  const home = await realOf(system.home) ?? system.home;
  send({ part: "home", home });
  // The walks use real paths, so the protected folders count in both forms. Their names need no read.
  const guarded = system.protected.flatMap((root) => [root, path.join(home, path.relative(system.home, root))]);
  return { ...request, system: { ...system, home, protected: guarded } };
}

async function answer(received: ReaderRequest) {
  const request = await resolveHome(received);
  if (request.kind === "folder") {
    const { folder, projects, system } = request;
    await Promise.all([listFolder(folder, system), gitFacts(folder), projectOf(folder, projects)]);
    return;
  }
  if (request.kind === "search") return search(request);
  const drives = await drivesOf(request.system.drives);
  await Promise.all([places(request.system, drives), recentFolders(request, drives)]);
}

process.once("message", (request: ReaderRequest) => {
  void answer(request).then(() => send({ part: "done" }));
});
