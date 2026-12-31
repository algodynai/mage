import fs from "node:fs";
import path from "node:path";

/** The folders that a project folder must stay apart from. */
export type ProjectFolderRoots = {
  /** The gateway data folder. */
  dataDir: string;
  /** The workspace of each configured agent, also of an inactive one. */
  workspaces: readonly string[];
};

/** The real path. For a path that does not exist yet, the real path of the nearest parent carries the rest. */
function realPath(target: string): string {
  try {
    // The native call also gives the stored letter case on macOS.
    return fs.realpathSync.native(target);
  } catch (error) {
    const parent = path.dirname(target);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === target) throw error;
    return path.join(realPath(parent), path.basename(target));
  }
}

const within = (root: string, dir: string) => {
  const relative = path.relative(root, dir);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

/**
 * Returns the real path of a project folder that a sandbox can mount. Throws when the folder is the same as,
 * inside or around one of the roots.
 */
export function checkProjectFolder(folder: string, { dataDir, workspaces }: ProjectFolderRoots): string {
  // Docker reads `--mount` as a CSV list, so such a name could set another mount source.
  const unsafe = /[,"\r\n]/;
  const real = realPath(path.resolve(folder));
  if (unsafe.test(folder) || unsafe.test(real)) {
    throw new Error(`A sandbox cannot mount the folder ${folder}: its path has a comma, quote or line break.`);
  }
  if ([dataDir, ...workspaces].map(realPath).some((root) => within(root, real) || within(real, root))) {
    throw new Error(`The folder ${folder} overlaps the data of Mage or the workspace of an agent. Choose another folder.`);
  }
  return real;
}
