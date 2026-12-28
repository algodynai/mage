import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { logError } from "../logging.js";
import { verifyCopy } from "./verify-copy.js";

async function exists(filename: string) {
  try { await fs.lstat(filename); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Moves a folder to a path that is not in use. A move to another volume makes a
 * verified copy. `beforeRemove` gets the previous folder before it goes away.
 */
export async function moveDirectory(source: string, destination: string, beforeRemove?: (retired: string) => Promise<void>) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  if (await exists(destination)) throw new Error(`The destination is already in use: ${destination}`);
  try {
    await fs.rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }

  const staging = await fs.mkdtemp(path.join(path.dirname(destination), ".mage-copy-"));
  const copy = path.join(staging, "copy");
  const retired = path.join(path.dirname(source), `.mage-moved-${randomUUID()}`);
  try {
    await fs.cp(source, copy, {
      recursive: true, force: false, errorOnExist: true, preserveTimestamps: true, verbatimSymlinks: true,
    });
    await verifyCopy(source, copy);
    if (await exists(destination)) throw new Error(`The destination is already in use: ${destination}`);
    // Retire the original path atomically once the other file system has a verified copy.
    await fs.rename(source, retired);
    try {
      await fs.rename(copy, destination);
    } catch (error) {
      await fs.rename(retired, source);
      throw error;
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch((error) =>
      logError("Could not remove the staging copy of a moved folder", error));
  }
  try {
    // A file that arrived after the first check is only in the previous folder, so keep that folder.
    await verifyCopy(retired, destination);
    await beforeRemove?.(retired);
    await fs.rm(retired, { recursive: true, force: true });
  } catch (error) {
    logError("Could not remove the verified copy's previous location", error);
  }
}
