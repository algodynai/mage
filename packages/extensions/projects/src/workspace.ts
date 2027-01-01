// The only module that touches a project folder. Each function takes `(machine, path)`.
import { execFile, fork } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkProjectFolder, type ProjectFolderRoots } from "@mage/shared/node/project-folder";
import type { Match, ProjectFolder, ReaderPart, ReaderRequest, ReaderSystem, RecentCandidate } from "./folder-reader.js";

const run = promisify(execFile);

export function assertLocalMachine(machine: string): void {
  if (machine !== "local") throw new Error(`Machine "${machine}" is not supported. Projects use the "local" machine only.`);
}

/** The absolute path that the folder of a person names. It touches no file. */
export function resolveFolder(machine: string, folder: string, home = os.homedir()): string {
  assertLocalMachine(machine);
  const expanded = folder === "~" || folder.startsWith("~/") ? path.join(home, folder.slice(2)) : folder;
  if (!path.isAbsolute(expanded)) throw new Error("The folder must be an absolute path or start with ~/.");
  return path.resolve(expanded);
}

/** Returns the real path of the folder, and creates the folder when it does not exist. */
export async function prepareFolder(machine: string, folder: string): Promise<string> {
  const resolved = resolveFolder(machine, folder);
  try {
    const stat = await fs.stat(resolved).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (stat && !stat.isDirectory()) throw new Error(`The folder ${resolved} is a file.`);
    await fs.mkdir(resolved, { recursive: true });
    return await fs.realpath(resolved);
  } catch (error) {
    // An error of the disk has a code, which a person cannot read.
    if ((error as NodeJS.ErrnoException).code) throw new Error(cannotCreate(resolved));
    throw error;
  }
}

const cannotCreate = (folder: string) => `Mage cannot create the folder ${folder}. Choose another folder.`;

/** A path that a sandbox can mount: apart from the data of Mage and from the workspaces. It creates nothing. */
export function checkFolder(folder: string, roots: ProjectFolderRoots): string {
  const resolved = resolveFolder("local", folder);
  try {
    return checkProjectFolder(resolved, roots);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw new Error(cannotCreate(resolved));
    throw error;
  }
}

/** Checks the Projects folder, creates it when it is missing, and returns its real path. */
export async function prepareProjectsFolder(folder: string, roots: ProjectFolderRoots): Promise<string> {
  return prepareFolder("local", checkFolder(folder, roots));
}

/** A folder name from the name of a person or the title of a project. */
function slug(text: string, fallback: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 40).replace(/^-+|-+$/g, "") || fallback;
}

const inside = (folder: string, parent: string) => folder === parent || folder.startsWith(parent + path.sep);

/** Creates the first of `name`, `name-2`, ... that neither the disk nor a record has. */
async function makeFree(parent: string, name: string, taken: readonly string[], count = 1): Promise<string> {
  const folder = path.join(parent, count === 1 ? name : `${name}-${count}`);
  if (!taken.some((used) => inside(used, folder))) {
    try {
      await fs.mkdir(folder);
      return folder;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return makeFree(parent, name, taken, count + 1);
}

export type MadeFolder = {
  dir: string;
  /** Removes the new folders again, when they are still empty. */
  remove(): Promise<void>;
};

/**
 * Makes a new folder `<root>/<user>/<project>`. `root` is a real path. A folder that exists is never taken, because
 * it can belong to another person. `records` lists the folder of each project, to keep names of removed folders.
 */
export async function makeProjectFolder(
  root: string,
  names: { user: string; project: string },
  owner: string,
  records: ReadonlyArray<{ owner: string; projectDir?: string; folderMade?: boolean }>,
): Promise<MadeFolder> {
  const taken = records.flatMap((record) => record.projectDir ?? []);
  const made = records.filter((record) => record.folderMade && record.projectDir &&
    path.dirname(path.dirname(record.projectDir)) === root);
  // The user folder of the earlier projects of this owner, when no other owner has a folder there.
  const own = made.filter((record) => record.owner === owner).map((record) => path.dirname(record.projectDir!))
    .find((folder) => !made.some((record) => record.owner !== owner && inside(record.projectDir!, folder)));
  const created: string[] = [];
  const remove = async () => {
    for (const folder of [...created].reverse()) await fs.rmdir(folder).catch(() => undefined);
  };
  let user: string;
  if (own) {
    user = own;
    if (await fs.mkdir(own).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      return false;
    })) created.push(own);
    // A link in place of the folder could point anywhere.
    if (await fs.realpath(own) !== own) throw new Error("The folder of your projects changed. Ask a superadmin for help.");
  } else {
    user = await makeFree(root, slug(names.user, "user"), taken);
    created.push(user);
  }
  try {
    const dir = await makeFree(user, slug(names.project, "project"), taken);
    created.push(dir);
    return { dir, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

/** The `origin` address of the git repo around the folder, without credentials. */
export async function readRepoUrl(machine: string, folder: string): Promise<string | undefined> {
  assertLocalMachine(machine);
  const url = await run("git", ["-C", folder, "remote", "get-url", "origin"])
    .then(({ stdout }) => stdout.trim(), () => "");
  if (!url) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return undefined; }
  if (/^https?:$/.test(parsed.protocol)) parsed.username = "";
  parsed.password = "";
  return parsed.toString();
}

/** What the folder picker needs to know about the computer. The tests give their own. */
export type FolderSystem = ReaderSystem & {
  /** The time for one answer. */
  deadlineMs: number;
  /** The time after which a search stops and gives what it found. */
  searchMs: number;
  /** The child file that does the reads. */
  reader: string;
};

export function localSystem(): FolderSystem {
  const source = fileURLToPath(new URL("./folder-reader.ts", import.meta.url));
  const home = os.homedir();
  const mac = process.platform === "darwin";
  return {
    platform: process.platform,
    home,
    drives: mac ? ["/Volumes"] : ["/mnt", `/media/${os.userInfo().username}`, `/run/media/${os.userInfo().username}`],
    protected: mac
      ? ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", "Public", "Library"].map((name) => path.join(home, name))
      : [],
    deadlineMs: 5000,
    searchMs: 3000,
    reader: existsSync(source) ? source : fileURLToPath(new URL("./folder-reader.js", import.meta.url)),
  };
}

export type Folder = { path: string; git?: true; blocked?: true };

/** Runs one request in a child process and returns the parts that came before the deadline or the cancel. */
function readInChild(request: ReaderRequest, system: FolderSystem, signal?: AbortSignal): Promise<ReaderPart[]> {
  return new Promise((resolve) => {
    const parts: ReaderPart[] = [];
    // More threads than the default of 4, so that a few reads that hang do not stop the others.
    const child = fork(system.reader, [], {
      execArgv: [], env: { ...process.env, UV_THREADPOOL_SIZE: "16" }, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    // The answer does not wait for the exit, because a process in a blocked read can stay.
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      child.kill("SIGKILL");
      child.unref();
      resolve(parts);
    };
    const timer = setTimeout(finish, system.deadlineMs);
    signal?.addEventListener("abort", finish, { once: true });
    child.on("error", finish);
    child.once("exit", finish);
    child.on("message", (part: ReaderPart) => {
      parts.push(part);
      if (part.part === "done") finish();
    });
    child.send(request);
    if (signal?.aborted) finish();
  });
}

/** The real path of Home as the child resolved it. The gateway itself reads nothing of Home, which can hang. */
const realHome = (parts: ReaderPart[], system: FolderSystem) =>
  parts.flatMap((part) => part.part === "home" ? [part.home] : [])[0] ?? system.home;

/** The path for an answer: `~` in place of Home, also when Home is behind a link. */
function shortPath(folder: string, homes: string[]): string {
  const base = homes.find((candidate) => inside(folder, candidate));
  return base === undefined ? folder : "~" + folder.slice(base.length);
}

export type FolderAnswer = {
  path: string;
  found: boolean;
  git?: { branch?: string };
  /** The title of a project of this person that works in this folder. */
  project?: string;
  folders: Folder[];
  cut?: true;
  problem?: "macos" | "permission" | "timeout";
};

/** Why there is no list. Without a list and without an error of the child, the read did not end in time. */
function folderProblem(folder: string, parts: ReaderPart[], system: FolderSystem): FolderAnswer["problem"] {
  if (parts.some((part) => part.part === "list" || part.part === "missing")) return undefined;
  const denied = parts.find((part) => part.part === "denied");
  if (denied) return denied.code === "EPERM" && system.platform === "darwin" ? "macos" : "permission";
  const home = realHome(parts, system);
  const guarded = system.protected.flatMap((root) => [root, path.join(home, path.relative(system.home, root))]);
  return guarded.some((root) => inside(folder, root)) ? "macos" : "timeout";
}

/** One folder and the folders in it. */
export async function readFolder(
  folder: string, { projects = [] }: { projects?: ProjectFolder[] }, system = localSystem(), signal?: AbortSignal,
): Promise<FolderAnswer> {
  const resolved = resolveFolder("local", folder, system.home);
  const parts = await readInChild({ kind: "folder", system, folder: resolved, projects }, system, signal);
  const list = parts.find((part) => part.part === "list");
  const repos = new Set(parts.flatMap((part) => part.part === "git-row" ? [part.name] : []));
  const homes = [system.home, realHome(parts, system)];
  const shown = shortPath(resolved, homes);
  const git = parts.find((part) => part.part === "git");
  const project = parts.find((part) => part.part === "project");
  const problem = folderProblem(resolved, parts, system);
  return {
    path: shown,
    found: !parts.some((part) => part.part === "missing"),
    ...(git && { git: git.branch ? { branch: git.branch } : {} }),
    ...(project && { project: project.title }),
    folders: (list?.names ?? []).map((name) => ({
      path: shortPath(path.join(resolved, name), homes), ...(repos.has(name) && { git: true as const }),
    })),
    ...(list?.cut && { cut: true as const }),
    ...(problem && { problem }),
  };
}

export type PickerStart = { recent: (Folder & { by?: string; at: string })[]; places: Folder[] };

/** The start of the picker. `recent` comes newest first. */
export async function readPickerStart(
  { recent, workspaces }: { recent: RecentCandidate[]; workspaces: string[] }, system = localSystem(), signal?: AbortSignal,
): Promise<PickerStart> {
  const parts = await readInChild({ kind: "start", system, recent, workspaces }, system, signal);
  const found = parts.flatMap((part) => part.part === "recent" ? [part] : []).sort((a, b) => a.index - b.index);
  const homes = [system.home, realHome(parts, system)];
  const rows = new Map<string, PickerStart["recent"][number]>();
  for (const { index, path: folder, git, blocked } of found) {
    const shown = shortPath(folder, homes);
    const { by, at } = recent[index]!;
    if (!rows.has(shown)) rows.set(shown, { path: shown, ...(git && { git }), ...(blocked && { blocked }), ...(by && { by }), at });
  }
  const drives = parts.flatMap((part) => part.part === "drive" ? [{ path: part.path, ...(part.git && { git: part.git }) }] : [])
    .sort((a, b) => a.path.localeCompare(b.path));
  return { recent: [...rows.values()].slice(0, 4), places: [{ path: "~" }, ...drives] };
}

/** Folders by a part of their name: first below `from`, then in Home. */
export async function searchFolders(
  text: string, from: string | undefined, system = localSystem(), signal?: AbortSignal,
): Promise<{ folders: Folder[]; cut?: true }> {
  const start = from === undefined ? undefined : resolveFolder("local", from, system.home);
  const parts = await readInChild({ kind: "search", system, text, from: start, searchMs: system.searchMs }, system, signal);
  const found = new Map<string, Match>();
  for (const match of parts.flatMap((part) => part.part === "matches" ? part.matches : [])) {
    if (!found.has(match.path)) found.set(match.path, match);
  }
  const folders = [...found.values()]
    .sort((a, b) => Number(b.below) - Number(a.below) || Number(b.starts) - Number(a.starts) ||
      Number(b.git) - Number(a.git) || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, 50)
    .map(({ path: folder, git }) => ({ path: shortPath(folder, [system.home, realHome(parts, system)]), ...(git && { git: true as const }) }));
  const cut = parts.some((part) => part.part === "cut") || !parts.some((part) => part.part === "done");
  return { folders, ...(cut && { cut: true as const }) };
}
