import { lstatSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { expandPath, getAgentDataDir, sanitizePathSegment, type AgentConfig } from "@mage/shared";
import { resolveWorkspaceDir } from "../config/index.js";
import { realPath } from "../durable/store-path.js";
import { logError } from "../logging.js";
import { moveDirectory } from "../util/move-directory.js";

/**
 * Where the gateway keeps the folders of an agent. The data folder is always
 * `<workspace>/data`. Uploads are gateway copies of chat attachments, so those
 * of an agent with an external workspace stay out of that workspace.
 */

type FolderAgent = Pick<AgentConfig, "id" | "workspace">;

function agentStateDir(home: string, agentId: string): string {
  return path.join(expandPath(home), "agents", sanitizePathSegment(agentId));
}

/** True when `<home>/agents/<id>` and the workspace are the same real folder. */
function isHomeWorkspace(home: string, agent: FolderAgent): boolean {
  return realPath(agentStateDir(home, agent.id)) === realPath(resolveWorkspaceDir(agent.workspace));
}

/** The uploads folder of all sessions of one agent. */
function agentUploadsDir(home: string, agent: FolderAgent): string {
  return isHomeWorkspace(home, agent)
    ? path.join(agentStateDir(home, agent.id), "uploads")
    : path.join(expandPath(home), "uploads", sanitizePathSegment(agent.id));
}

export function getSessionUploadsDir(home: string, agent: FolderAgent, sessionId: string): string {
  return path.join(agentUploadsDir(home, agent), sanitizePathSegment(sessionId));
}

const entry = (filename: string) => lstatSync(filename, { throwIfNoEntry: false });

/** Empty folders hold nothing to lose: a sandbox leaves them behind as mount targets. */
function hasFiles(dir: string): boolean {
  if (!entry(dir)?.isDirectory()) return true;
  return readdirSync(dir, { withFileTypes: true })
    .some((child) => !child.isDirectory() || hasFiles(path.join(dir, child.name)));
}

/** Refuses a sandbox that would hide the files of an old data folder, or follow a link out of the workspace. */
export function assertDataDirReady(home: string, agent: FolderAgent) {
  if (isHomeWorkspace(home, agent)) return;
  const data = getAgentDataDir(resolveWorkspaceDir(agent.workspace));
  const old = path.join(agentStateDir(home, agent.id), "data");
  if (entry(data)?.isSymbolicLink()) throw new Error(`Sandbox data folder must not be a link: ${data}`);
  if (entry(old) && realPath(old) !== realPath(data) && hasFiles(old)) {
    throw new Error(`The old data folder ${old} still has files. The data folder is now ${data}. ` +
      "Restart the gateway to move them. If both folders have files, keep one folder and move the other away.");
  }
}

/** `rmdir` only: a file that another process writes at this moment stays. */
async function removeEmptyFolders(dir: string) {
  for (const name of await fs.readdir(dir)) await removeEmptyFolders(path.join(dir, name));
  await fs.rmdir(dir);
}

async function moveFolder(from: string, to: string) {
  const source = entry(from);
  if (!source || realPath(from) === realPath(to)) return;
  const target = entry(to);
  if (source.isSymbolicLink() || target?.isSymbolicLink()) {
    throw new Error(`Mage does not move a folder through a link. It changed neither: ${from} and ${to}.`);
  }
  if (!hasFiles(from)) return removeEmptyFolders(from);
  if (target) {
    if (hasFiles(to)) {
      throw new Error(`Two folders have files. Mage changed neither: ${from} and ${to}. ` +
        "Keep one folder and move the other away.");
    }
    await removeEmptyFolders(to);
  }
  await moveDirectory(from, to);
}

/**
 * The start pass: moves the folders that a sandboxed agent with an external
 * workspace kept in the gateway home. A problem with one does not stop the others.
 */
export async function moveAgentFolders(home: string, agents: readonly AgentConfig[]) {
  for (const agent of agents) {
    if (!agent.sandbox?.enabled) continue;
    const report = (error: unknown) => logError("Could not move an agent folder", error, { agentId: agent.id });
    try {
      if (isHomeWorkspace(home, agent)) continue;
      const stateDir = agentStateDir(home, agent.id);
      const data = getAgentDataDir(resolveWorkspaceDir(agent.workspace));
      // A linked agents/ folder can be the workspace that this agent had before.
      if (entry(stateDir)?.isSymbolicLink()) {
        throw new Error(`Mage does not move a folder through a link. It changed neither: ${stateDir} and ${path.dirname(data)}.`);
      }
      await moveFolder(path.join(stateDir, "data"), data).catch(report);
      await moveFolder(path.join(stateDir, "uploads"), agentUploadsDir(home, agent)).catch(report);
      // Default agent discovery reads each folder in agents/, so do not keep an empty one.
      if (entry(stateDir)?.isDirectory() && (await fs.readdir(stateDir)).length === 0) await fs.rmdir(stateDir);
    } catch (error) {
      report(error);
    }
  }
}
