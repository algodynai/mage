// Pack the gateway in one archive. macOS copies, checks, and deletes an app file by file during an update,
// so about 33,000 loose files kept the app closed for about 20 seconds.
import fs from "node:fs";
import path from "node:path";
import { createPackageWithOptions, listPackage, statFile } from "@electron/asar";
import { machOFiles } from "./mac-sign.mjs";

export const GATEWAY_ARCHIVE = "gateway.asar";
/** macOS loads and signs native files only from the disk. */
const NATIVE_FILES = "{*.node,esbuild}";
/** An agent reads and runs the built-in skills with other programs. See `outsideArchive` in the gateway. */
const SKILLS_DIR = path.join("dist", "skills");

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(file);
    else yield file;
  }
}

/** Compare the archive with the stage. A wrong archive must stop the build, not the installed app. */
export function checkArchive(stage, archive) {
  const packed = new Set(listPackage(archive, { isPack: false }).map((file) => file.replace(/^[\\/]/, "")));
  const onDisk = new Set([...machOFiles(stage)].map((file) => path.relative(stage, file)));
  let skills = 0;
  for (const file of files(stage)) {
    const relative = path.relative(stage, file);
    if (!packed.has(relative)) throw new Error(`The gateway archive does not contain ${relative}.`);
    const isSkill = relative.startsWith(`${SKILLS_DIR}${path.sep}`);
    if (isSkill) skills++;
    if (!isSkill && !onDisk.has(relative)) continue;
    const unpacked = path.join(`${archive}.unpacked`, relative);
    if (!statFile(archive, relative).unpacked || !fs.statSync(unpacked, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`The gateway archive must keep ${relative} on disk.`);
    }
  }
  if (!skills) throw new Error(`No built-in skills in ${path.join(stage, SKILLS_DIR)}.`);
}

export async function packGateway(stage, archive) {
  fs.rmSync(archive, { force: true });
  fs.rmSync(`${archive}.unpacked`, { recursive: true, force: true });
  await createPackageWithOptions(stage, archive, { unpack: NATIVE_FILES, unpackDir: SKILLS_DIR });
  checkArchive(stage, archive);
}
