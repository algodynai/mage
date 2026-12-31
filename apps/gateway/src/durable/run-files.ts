import { randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DURABLE_MAIN_SESSION_ID } from "@mage/shared";
import { getAgent } from "../config/index.js";
import { getConversationFiles } from "../media/conversation-files.js";
import { ensureMediaDirectories, getMediaDir, getMediaFileMetadata, getMediaOutboundDir, registerMediaFile, removeMediaFile } from "../media/metadata.js";
import { MAX_UPLOAD_SIZE_BYTES, resolveUploadMimeType, UploadTypeError } from "../media/upload.js";
import { ROOM_FILE_CHUNK_BYTES, roomAttachmentMetadata, type RoomAttachment } from "../rooms/file-tools.js";
import { withRoomFileSource } from "./room-file-source.js";

/** One file of a request or of a reply, as this gateway keeps it. */
export type RunFile = {
  /** Media ID on this gateway. Absent: the file could not be copied. */
  fileId?: string;
  /** Media ID on the gateway that sent the file. */
  remoteId?: string;
  name: string;
  size: number;
  mimeType: string;
  /** Where the receiving agent has its copy. */
  path?: string;
  error?: string;
  /** Set on a delivered copy outside the conversation files of Main: the session whose folder has it. */
  session?: string;
};

export type RunFileSource = Parameters<typeof withRoomFileSource>[1];
export type RunFileOwner = { agentId: string; userId?: string };

export const MAX_FILE_MB = MAX_UPLOAD_SIZE_BYTES / 1024 / 1024;

/** Why a file can't be sent, with its name. */
function sendError(name: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "File exceeds the 25MB upload limit.") {
    return new Error(`“${name}” is larger than ${MAX_FILE_MB} MB, the limit per file. Nothing was sent.`);
  }
  if (error instanceof UploadTypeError) return new Error(`“${name}” has a file type that can't be sent. Nothing was sent.`);
  const hint = message.startsWith("Attach a file inside") ? " Copy it there first." : "";
  return new Error(`“${name}”: ${message}${hint} Nothing was sent.`);
}

/** Stores a file as media of one agent and user, so that the user can open it. */
export async function keepRunFile(source: RoomAttachment, name: string, owner: RunFileOwner): Promise<RunFile> {
  const { mimeType } = roomAttachmentMetadata(name);
  await ensureMediaDirectories();
  const fileId = randomUUID();
  const storedFilename = `${fileId}${path.extname(name)}`;
  const target = path.join(getMediaOutboundDir(), storedFilename);
  try {
    await pipeline(Readable.from(source.bytes), createWriteStream(target, { flags: "wx", mode: 0o600 }));
    const { size } = await fs.stat(target);
    if (size !== source.size) throw new Error("File size changed during transfer.");
    await registerMediaFile({ direction: "outbound", fileId, filename: name, storedFilename, path: target, mimeType, size,
      agentId: owner.agentId, userId: owner.userId, sessionId: DURABLE_MAIN_SESSION_ID });
    return { fileId, name, size, mimeType };
  } catch (error) {
    await fs.rm(target, { force: true });
    throw error;
  }
}

/** Checks and copies every file that an agent attaches. One bad file fails them all. */
export async function snapshotRunFiles(paths: readonly string[], access: RunFileSource, owner: RunFileOwner): Promise<RunFile[]> {
  const files: RunFile[] = [];
  try {
    for (const requested of paths) {
      try {
        files.push(await withRoomFileSource({ path: requested }, access, (source, name) => keepRunFile(source, name, owner)));
      } catch (error) {
        throw sendError(path.basename(requested), error);
      }
    }
    return files;
  } catch (error) {
    await removeRunFiles(files);
    throw error;
  }
}

export async function removeRunFiles(files: readonly RunFile[]) {
  for (const { fileId } of files) if (fileId) await removeMediaFile(fileId);
}

/** The bytes of a stored file, in the chunks that the transfer takes. */
export async function readRunFile(fileId: string): Promise<RoomAttachment> {
  const media = await getMediaFileMetadata(fileId);
  if (!media) throw new Error("File not found.");
  return { size: media.size, bytes: fileBytes(media.path) };
}

/** Opens the file only when somebody reads it, so that a missing file is an error of the reader. */
export async function* fileBytes(file: string): AsyncGenerator<Buffer> {
  yield* createReadStream(file, { highWaterMark: ROOM_FILE_CHUNK_BYTES });
}

/**
 * Gives an agent its own copy in its conversation files folder, and returns the path that its prompt uses.
 * The exclusive open never replaces a file and never follows a symlink.
 */
async function deliver(source: string, name: string, owner: RunFileOwner, sessionId: string): Promise<string> {
  const sandboxed = getAgent(owner.agentId)?.sandbox?.enabled === true;
  const folder = getConversationFiles(owner.agentId, sessionId, owner.userId, sandboxed);
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let index = 1; ; index++) {
    const candidate = index === 1 ? name : `${stem}-${index}${extension}`;
    try {
      await fs.copyFile(source, path.join(folder.hostPath, candidate), constants.COPYFILE_EXCL);
      return path.posix.join(folder.runtimePath, candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** Copies stored files to an agent, into the conversation files of `sessionId`. Each returned entry has its path. */
export async function deliverRunFiles(files: readonly RunFile[], owner: RunFileOwner, sessionId: string = DURABLE_MAIN_SESSION_ID): Promise<RunFile[]> {
  const delivered: RunFile[] = [];
  for (const file of files) {
    const media = file.fileId ? await getMediaFileMetadata(file.fileId) : undefined;
    if (file.fileId && !media) throw new Error("File not found.");
    delivered.push(media ? {
      ...file, path: await deliver(media.path, file.name, owner, sessionId),
      ...(sessionId !== DURABLE_MAIN_SESSION_ID && { session: sessionId }),
    } : file);
  }
  return delivered;
}

/** Takes back copies, each from the folder that it went to. */
export async function discardRunFiles(files: readonly RunFile[], owner: RunFileOwner) {
  for (const { path: copy, session = DURABLE_MAIN_SESSION_ID } of files) {
    if (!copy) continue;
    const folder = getConversationFiles(owner.agentId, session, owner.userId);
    await fs.rm(path.join(folder.hostPath, path.basename(copy)), { force: true });
  }
  await removeRunFiles(files);
}

/** Files that arrive wait here until all files of their request are complete. */
export const incomingDir = () => path.join(getMediaDir(), "incoming-runs");

export async function writeIncoming(source: RoomAttachment): Promise<string> {
  await fs.mkdir(incomingDir(), { recursive: true });
  const target = path.join(incomingDir(), randomUUID());
  try {
    await pipeline(Readable.from(source.bytes), createWriteStream(target, { flags: "wx", mode: 0o600 }));
  } catch (error) {
    await fs.rm(target, { force: true });
    throw error;
  }
  return target;
}

function formatFileSize(size: number) {
  return size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** The files of a run as a client gets them: without paths and errors. */
export function toPublicRunFiles({ files, replyFiles }: { files: RunFile[]; replyFiles: RunFile[] }) {
  const shown = (list: RunFile[]) => list.map(({ fileId, name, size, mimeType }) => ({ ...(fileId && { fileId }), name, size, mimeType }));
  return { ...(files.length && { files: shown(files) }), ...(replyFiles.length && { replyFiles: shown(replyFiles) }) };
}

/** The list that an agent reads. */
export function runFileList(files: readonly RunFile[]) {
  if (!files.length) return "";
  return ["Files:", ...files.map((file) => file.path
    ? `- ${file.name} (${formatFileSize(file.size)}): ${file.path}`
    : `- “${file.name}” could not be copied: ${file.error ?? "Unknown error"}`)].join("\n");
}

export const parseRunFiles = (json: string | undefined): RunFile[] => json ? JSON.parse(json) as RunFile[] : [];

/** A name, type and size that another gateway announced. It refuses a bad one and never repairs it. */
export function validIncoming({ name, size }: { name: string; size: number }) {
  try {
    return roomAttachmentMetadata(name).name === name && Number.isSafeInteger(size) && size >= 0 && size <= MAX_UPLOAD_SIZE_BYTES
      && !!resolveUploadMimeType(undefined, name);
  } catch {
    return false;
  }
}
