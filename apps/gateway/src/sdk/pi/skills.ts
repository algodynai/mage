import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * The desktop app packs the gateway in gateway.asar, which only its own runtime can read. The build also puts the
 * skills on disk in gateway.asar.unpacked, because an agent reads and runs them with other programs.
 */
export function outsideArchive(file: string): string {
  return file.replace(/([\\/]gateway\.asar)(?=[\\/])/, "$1.unpacked");
}

export function getBuiltInSkillsDir(): string {
  return outsideArchive(fileURLToPath(new URL("../../skills", import.meta.url)));
}

export async function createManagedSkillsStaging(skills: readonly { name: string; directory: string }[]) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mage-run-skills-"));
  const cleanup = () => fs.rm(directory, { recursive: true, force: true });
  try {
    for (const skill of skills) await fs.symlink(skill.directory, path.join(directory, skill.name), "dir");
    return { directory, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
