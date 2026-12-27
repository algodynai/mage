import { constants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { getConfigPath, loadConfig } from "../config/index.js";
import { durableStorePath, ignoreDurableStore, prepareDurableStore, realPath } from "../durable/store-path.js";
import { logWarn } from "../logging.js";
import { acquireHomeLock } from "./home-lock.js";
import {
  agentRunDatabase, attachmentPaths, backupManifest, copyAttachments, durableVersion, fileState, inventoryStores,
  isAttachmentPath, logicalStore, missing, roomDatabase, type BackupManifest,
} from "./backup.js";

const journalName = "restore-in-progress.json";
const reportName = "restore-report.json";
const reportStatus = z.object({ at: z.string().datetime(), outcome: z.enum(["ok", "failed"]) });
const externalStore = /[/\\]durable[/\\]agent\.sqlite(?:-wal|-shm)?$/;
const storePath = /^agents\/(?!\.{1,2}\/)[^/\\]+\/durable\/agent\.sqlite(?:-wal|-shm)?$/;
const journalSchema = z.object({
  stage: z.string().regex(/^\.durable-restore-[A-Za-z0-9]+$/),
  suffix: z.string().regex(/^\.pre-restore-[\dTZ-]+-[A-Za-z0-9]+$/),
  targets: z.array(z.union([
    z.object({
      relative: z.string().refine((name) =>
        isAttachmentPath(name) || storePath.test(name) || [roomDatabase, agentRunDatabase].flatMap((db) => [db, db + "-wal", db + "-shm"]).includes(name)),
      replace: z.boolean(),
    }),
    // A store outside the home. The journal holds real paths, so a rollback does not read the config.
    z.object({
      file: z.string().refine((name) => path.isAbsolute(name) && externalStore.test(name)),
      staged: z.string().refine(path.isAbsolute).optional(),
      replace: z.boolean(),
    }).refine(({ file, staged }) => staged === undefined || staged.startsWith(file + ".restore-") && !/[/\\]/.test(staged.slice(file.length))),
  ])),
});
type Journal = z.infer<typeof journalSchema>;
type Target = Journal["targets"][number];

/** Where one journal target is on disk, and where its replacement waits. */
function locate(home: string, stage: string, target: Target) {
  if ("relative" in target) {
    return {
      root: home, name: target.relative, file: path.join(home, target.relative),
      stageRoot: stage, stageName: target.relative, staged: path.join(stage, target.relative),
    };
  }
  const root = path.dirname(path.dirname(target.file));
  const name = "durable/" + path.basename(target.file);
  const staged = target.staged ?? target.file + ".restore";
  const stageName = "durable/" + path.basename(staged);
  return { root, name, file: target.file, stageRoot: root, stageName, staged };
}

export async function readRestoreOutcome(home: string) {
  const raw = await fs.readFile(path.join(home, reportName), "utf8").catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (raw !== undefined) return reportStatus.parse(JSON.parse(raw));
}

export function assertRestoreComplete(home: string) {
  if (existsSync(path.join(home, journalName))) {
    throw new Error("A Durable restore was interrupted. Run mage durable restore again before starting the gateway.");
  }
}

async function writeJson(home: string, name: string, data: unknown) {
  await fs.writeFile(path.join(home, name + ".tmp"), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(path.join(home, name + ".tmp"), path.join(home, name));
}

async function cleanStage(stage: string) {
  await fs.rm(stage, { recursive: true, force: true }).catch((error: unknown) => {
    logWarn("Could not remove Durable restore staging directory", { error: String(error) });
  });
}

async function cleanExternalStage(targets: Journal["targets"]) {
  for (const target of targets) {
    if (!("staged" in target) || !target.staged) continue;
    // The check of a staged database can leave its side files.
    for (const sidecar of ["", "-wal", "-shm"]) {
      await fs.rm(target.staged + sidecar, { force: true }).catch((error: unknown) => {
        logWarn("Could not remove a staged Durable store", { error: String(error) });
      });
    }
  }
}

async function rollBack(home: string, journal: Journal) {
  const stage = path.join(home, journal.stage);
  for (const target of [...journal.targets].reverse()) {
    const { root, name, file, stageRoot, stageName, staged } = locate(home, stage, target);
    if (target.replace && !await fileState(stageRoot, stageName)) {
      await fs.rename(file, staged);
    }
    if (await fileState(root, name + journal.suffix)) {
      await fs.rename(file + journal.suffix, file);
    }
  }
  await fs.unlink(path.join(home, journalName));
  await cleanExternalStage(journal.targets);
  await cleanStage(stage);
}

async function loadManifest(root: string) {
  if (!(await fileState(root, "manifest.json"))?.isFile()) {
    throw new Error("Incomplete backup: manifest.json is missing.");
  }
  const manifest = backupManifest.parse(JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8")));
  const installed = await durableVersion();
  if (manifest.durableVersion !== installed) {
    throw new Error(`Backup Pi Durable version ${manifest.durableVersion} does not match installed version ${installed}.`);
  }
  const agents = new Set<string>();
  for (const { id, store } of manifest.agents) {
    if (agents.has(id) || !storePath.test(store) || store !== `agents/${id}/durable/agent.sqlite`) {
      throw new Error("Invalid agent store in backup manifest.");
    }
    agents.add(id);
  }
  if (new Set(manifest.attachments).size !== manifest.attachments.length || !manifest.attachments.every(isAttachmentPath)) {
    throw new Error("Invalid attachment paths in backup manifest.");
  }
  return manifest;
}

async function stageDatabase(root: string, destination: string, relative: string) {
  if (!(await fileState(root, relative))?.isFile()) throw new Error(`Missing backup database: ${relative}`);
  await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  await fs.copyFile(path.join(root, relative), destination, constants.COPYFILE_EXCL);
  const db = new Database(destination, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("quick_check", { simple: true }) !== "ok") throw new Error(`Invalid backup database: ${relative}`);
  } finally {
    db.close();
  }
}

type RestoreReport = { at: string; backupAt: string; outcome: "ok"; agents: string[]; watermarks: BackupManifest["watermarks"] };

/** The store path of each configured agent. */
async function configuredStores(home: string) {
  if (!existsSync(getConfigPath())) return new Map<string, string>();
  const agents = loadConfig().agents;
  // An operator can restore before the first start of a new version.
  for (const agent of agents) await prepareDurableStore(home, agent);
  return new Map(agents.map((agent) => [agent.id, durableStorePath(agent.workspace)]));
}

async function installBackup(
  home: string, root: string, manifest: BackupManifest, configured: Map<string, string>, report: RestoreReport,
) {
  const stage = await fs.mkdtemp(path.join(home, ".durable-restore-"));
  const stageId = path.basename(stage).split("-").at(-1)!;
  const realHome = realPath(home);
  // The journal target of a live store: relative to the home when it is there, else real paths.
  const storeTargets = (logical: string, live: string, replace: boolean): Target[] => ["", "-wal", "-shm"].map((sidecar) => {
    const replaces = replace && !sidecar;
    if (live === path.join(realHome, logical)) return { relative: logical + sidecar, replace: replaces };
    return { file: live + sidecar, ...(replaces && { staged: `${live}.restore-${stageId}` }), replace: replaces };
  });
  let swapping = false;
  const targets: Target[] = [];
  const stores = new Map<Target, string>();
  try {
    const restored = new Set(manifest.agents.map(({ id }) => id));
    for (const { id, store } of manifest.agents) {
      const filename = configured.get(id);
      const live = storeTargets(store, filename ? realPath(filename) : path.join(realHome, store), true);
      stores.set(live[0], store);
      targets.push(...live);
    }
    for (const { id, root: liveRoot, relative } of await inventoryStores(home, configured, true)) {
      if (restored.has(id)) continue;
      targets.push(...storeTargets(logicalStore(home, id), path.join(realPath(liveRoot), relative), false));
    }
    const databases = [roomDatabase, ...(manifest.agentRuns ? [manifest.agentRuns] : [])];
    const replacements = new Set([...databases, ...manifest.attachments]);
    targets.push(...[...new Set([
      // Without agent runs in the backup, the current agent runs still move aside.
      ...[roomDatabase, agentRunDatabase].flatMap((name) => [name, name + "-wal", name + "-shm"]),
      ...await attachmentPaths(home), ...manifest.attachments,
    ])].map((relative) => ({ relative, replace: replacements.has(relative) })));

    for (const relative of databases) await stageDatabase(root, path.join(stage, relative), relative);
    for (const [target, store] of stores) await stageDatabase(root, locate(home, stage, target).staged, store);
    for (const relative of manifest.attachments) {
      if (!(await fileState(root, relative))?.isDirectory()) throw new Error(`Missing backup attachment directory: ${relative}`);
      await copyAttachments(root, stage, relative);
    }

    const journal: Journal = {
      stage: path.basename(stage),
      suffix: `.pre-restore-${report.at.replace(/[:.]/g, "-")}-${stageId}`,
      targets,
    };
    for (const target of journal.targets) {
      const { root: liveRoot, name, file } = locate(home, stage, target);
      await fileState(liveRoot, name);
      if (await fileState(liveRoot, name + journal.suffix)) throw new Error("Pre-restore file already exists.");
      if (!target.replace) continue;
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      if (externalStore.test(file)) await ignoreDurableStore(path.dirname(file));
    }
    await writeJson(home, journalName, journal);
    swapping = true;
    try {
      for (const target of journal.targets) {
        const { root: liveRoot, name, file, staged } = locate(home, stage, target);
        if (await fileState(liveRoot, name)) await fs.rename(file, file + journal.suffix);
        if (target.replace) await fs.rename(staged, file);
      }
      await writeJson(home, reportName, report);
      await fs.unlink(path.join(home, journalName));
    } catch (error) {
      await rollBack(home, journal);
      throw error;
    }
    swapping = false;
  } finally {
    if (!swapping) {
      await cleanExternalStage(targets);
      await cleanStage(stage);
    }
  }
}

export async function restoreHome(home: string, backup: string) {
  const lock = acquireHomeLock(home);
  const at = new Date().toISOString();
  let manifest: BackupManifest | undefined;
  try {
    const journal = await fs.readFile(path.join(home, journalName), "utf8").catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (journal !== undefined) await rollBack(home, journalSchema.parse(JSON.parse(journal)));
    const root = path.resolve(backup);
    manifest = await loadManifest(root);
    const report: RestoreReport = { at, outcome: "ok", backupAt: manifest.at, agents: manifest.agents.map(({ id }) => id), watermarks: manifest.watermarks };
    await installBackup(home, root, manifest, await configuredStores(home), report);
    return report;
  } catch (error) {
    await writeJson(home, reportName, {
      at, outcome: "failed", agents: manifest?.agents.map(({ id }) => id) ?? [], watermarks: manifest?.watermarks ?? [],
    });
    throw error;
  } finally {
    lock.release();
  }
}
