// The only module that touches a project folder. Each function takes `(machine, path)`.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { checkProjectFolder, type ProjectFolderRoots } from "@mage/shared/node/project-folder";

const run = promisify(execFile);

export function assertLocalMachine(machine: string): void {
  if (machine !== "local") throw new Error(`Machine "${machine}" is not supported. Projects use the "local" machine only.`);
}

/** The absolute path that the folder of a person names. It touches no file. */
export function resolveFolder(machine: string, folder: string): string {
  assertLocalMachine(machine);
  const expanded = folder.startsWith("~/") ? path.join(os.homedir(), folder.slice(2)) : folder;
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
