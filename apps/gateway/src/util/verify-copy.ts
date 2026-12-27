import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

async function digest(filename: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

/** Throws when the copy of a file, folder or link does not match the original. */
export async function verifyCopy(source: string, destination: string): Promise<void> {
  const [original, copy] = await Promise.all([fs.lstat(source), fs.lstat(destination)]);
  if (original.isDirectory() && copy.isDirectory()) {
    const [names, copies] = await Promise.all([fs.readdir(source), fs.readdir(destination)]);
    if (names.sort().join("\0") === copies.sort().join("\0")) {
      for (const name of names) await verifyCopy(path.join(source, name), path.join(destination, name));
      return;
    }
  } else if (original.isFile() && copy.isFile() && original.size === copy.size) {
    const [sourceHash, copyHash] = await Promise.all([digest(source), digest(destination)]);
    if (sourceHash === copyHash) return;
  } else if (original.isSymbolicLink() && copy.isSymbolicLink()) {
    if (await fs.readlink(source) === await fs.readlink(destination)) return;
  }
  throw new Error(`The copy of ${source} did not match the original.`);
}
