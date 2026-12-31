// The only module that touches a project folder. Each function takes `(machine, path)`.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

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
  const stat = await fs.stat(resolved).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (stat && !stat.isDirectory()) throw new Error(`The folder ${resolved} is a file.`);
  await fs.mkdir(resolved, { recursive: true });
  return fs.realpath(resolved);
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
