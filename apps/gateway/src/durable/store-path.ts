import { constants, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentConfig } from "@mage/shared";
import { resolveWorkspaceDir } from "../config/index.js";
import { logError } from "../logging.js";
import { verifyCopy } from "../util/verify-copy.js";

/**
 * The only module that knows where the Durable store of an agent is.
 * The store is `<workspace>/durable/agent.sqlite`. Before this layout it was
 * `<home>/agents/<id>/durable/agent.sqlite`.
 */

type StoreAgent = Pick<AgentConfig, "id" | "workspace">;

const database = "agent.sqlite";
const copying = database + ".moving";
const storeFiles = [database, database + "-wal", database + "-shm"];
const ignoreFile = ".gitignore";
const ignoreContent = ".gitignore\nagent.sqlite*\n";

export class DurableStoreConflictError extends Error {
  constructor(first: string, second: string) {
    super(`Two Durable stores are in the way of each other. Mage changed neither: ${first} and ${second}. ` +
      "Keep the correct folder and move the other folder away.");
    this.name = "DurableStoreConflictError";
  }
}

export function durableStorePath(workspace: string): string {
  return path.join(resolveWorkspaceDir(workspace), "durable", database);
}

export function legacyDurableStorePath(home: string, agentId: string): string {
  return path.join(home, "agents", agentId, "durable", database);
}

export function realPath(filename: string): string {
  try {
    return realpathSync(filename);
  } catch (error) {
    const parent = path.dirname(filename);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === filename) throw error;
    return path.join(realPath(parent), path.basename(filename));
  }
}

const prepared = new Set<string>();

/** Each `durable` folder that this process prepared. Sandboxes keep them masked. */
export function preparedDurableDirs(): readonly string[] {
  return [...prepared];
}

/** Git must not list the store. An existing file of the user stays as it is. */
export async function ignoreDurableStore(directory: string) {
  await fs.writeFile(path.join(directory, ignoreFile), ignoreContent, { flag: "wx" }).catch(unless("EEXIST"));
}

/** The same folder for a sandbox launch. Docker needs the mount target, also under a read-only workspace. */
export function createDurableMaskTarget(directory: string) {
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error("Sandbox mount requires a directory: " + directory);
  try {
    writeFileSync(path.join(directory, ignoreFile), ignoreContent, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

const pending = new Map<string, Promise<unknown>>();

/** Completes or runs the move of the store of one agent, then returns the store path. */
export function prepareDurableStore(home: string, agent: StoreAgent): Promise<string> {
  const key = home + "\0" + agent.id;
  const run = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => prepare(home, agent));
  pending.set(key, run);
  void run.finally(() => {
    if (pending.get(key) === run) pending.delete(key);
  }).catch(() => undefined);
  return run;
}

/** The start pass: one agent with a problem does not stop the others. */
export async function prepareDurableStores(home: string, agents: readonly StoreAgent[]) {
  for (const agent of agents) {
    await prepareDurableStore(home, agent)
      .catch((error: unknown) => logError("Could not prepare the Durable store", error, { agentId: agent.id }));
  }
}

function unless(code: string) {
  return (error: NodeJS.ErrnoException) => {
    if (error.code !== code) throw error;
  };
}

const stat = (filename: string) => fs.lstat(filename).catch(unless("ENOENT"));
const namesIn = async (directory: string) => await fs.readdir(directory).catch(unless("ENOENT")) ?? [];

async function holdsStore(directory: string) {
  for (const name of storeFiles) if (await stat(path.join(directory, name))) return true;
  return false;
}

async function isMageIgnore(directory: string) {
  return await fs.readFile(path.join(directory, ignoreFile), "utf8").catch(unless("ENOENT")) === ignoreContent;
}

async function prepare(home: string, agent: StoreAgent) {
  const store = durableStorePath(agent.workspace);
  const target = path.dirname(store);
  // Record it first: a failed move must not leave a store without a mask.
  prepared.add(realPath(target));
  const agentDir = path.dirname(path.dirname(legacyDurableStorePath(home, agent.id)));
  const old = path.join(agentDir, "durable");
  const elsewhere = realPath(agentDir) !== realPath(path.dirname(target)) && realPath(old) !== realPath(target);
  // An unfinished move can have no other place to go when the workspace changed back.
  if (elsewhere || await stat(old + ".moving")) {
    await move(old, target);
    // Default agent discovery reads each folder in agents/, so do not keep an empty one.
    if ((await stat(agentDir))?.isDirectory() && (await namesIn(agentDir)).length === 0) await fs.rmdir(agentDir);
  }
  if ((await stat(target))?.isDirectory()) await ignoreDurableStore(target);
  return store;
}

async function move(old: string, target: string) {
  const moving = old + ".moving";
  if (await stat(moving)) {
    if (await holdsStore(moving) && await holdsStore(old)) throw new DurableStoreConflictError(moving, old);
    // The rename to agent.sqlite is the commit point of the copy.
    const committed = await stat(path.join(target, database));
    if (!committed) await copyStore(moving, target);
    // The workspace can change between two starts: never remove a store for a database that is not its copy.
    // The -wal file holds writes that are not in the database yet.
    else for (const name of [database, database + "-wal"]) {
      if (!await stat(path.join(moving, name))) continue;
      await verifyCopy(path.join(moving, name), path.join(target, name)).catch(() => {
        throw new DurableStoreConflictError(moving, target);
      });
    }
    await removeCopied(moving, target);
    return;
  }

  const source = await stat(old);
  if (!source) return;
  const names = await namesIn(target);
  const onlyIgnore = names.length === 1 && names[0] === ignoreFile && await isMageIgnore(target);
  if (names.length && !onlyIgnore) {
    // Without a store in the old folder, nothing is at risk.
    if (await holdsStore(old)) throw new DurableStoreConflictError(old, target);
    return;
  }
  if (!source.isDirectory()) throw new Error(`Mage cannot move the Durable store through a link: ${old}. Move it to ${target}.`);
  await ignoreDurableStore(old);
  if (onlyIgnore) await fs.unlink(path.join(target, ignoreFile));
  try {
    await fs.rename(old, target);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  await fs.rename(old, moving);
  await copyStore(moving, target);
  await removeCopied(moving, target);
}

/** The entries of the copy must be on the disk before the source goes, also after a failed first try. */
async function removeCopied(source: string, target: string) {
  await flush(target);
  await flush(path.dirname(target));
  await fs.rm(source, { recursive: true, force: true });
}

/** Copies a store to another volume. The database is complete only after its last rename. */
async function copyStore(source: string, target: string) {
  await fs.mkdir(target, { recursive: true, mode: 0o700 });
  const names = await namesIn(source);
  const copies = names.filter((name) => name !== database).map((name) => [name, name] as const);
  if (names.includes(database)) copies.push([database, copying]);
  for (const [name, copy] of copies) {
    const destination = path.join(target, copy);
    await fs.rm(destination, { recursive: true, force: true });
    await fs.cp(path.join(source, name), destination, {
      recursive: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
    });
    await verifyCopy(path.join(source, name), destination);
    await sync(destination);
  }
  if (names.includes(database)) await fs.rename(path.join(target, copying), path.join(target, database));
}

// The source goes away after the copy, so the copy must be on the disk.
async function sync(filename: string) {
  const info = await fs.lstat(filename);
  if (info.isDirectory()) for (const name of await fs.readdir(filename)) await sync(path.join(filename, name));
  if (info.isDirectory() || info.isFile()) await flush(filename);
}

async function flush(filename: string) {
  const file = await fs.open(filename, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
