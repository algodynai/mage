import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MAX_UPLOAD_SIZE_BYTES } from "../media/upload.js";
import { ROOM_FILE_CHUNK_BYTES as CHUNK_BYTES, roomAttachmentMetadata, type RoomAttachment } from "./file-tools.js";
import { PeerOfflineError, type RoomFrame, type RoomPeerHub } from "./peer-hub.js";

const WINDOW_BYTES = 2 * 1024 * 1024;
const HEADER_BYTES = 16;
const NO_PROGRESS_MS = 30_000;
const IDLE_MS = 60_000;
const COMMIT_MS = 120_000;
const transferId = z.string().uuid();
const written = z.number().int().nonnegative().max(MAX_UPLOAD_SIZE_BYTES);
const binding = { roomId: z.string().uuid(), agent: z.string().regex(/^[A-Za-z0-9_-]+$/), generation: z.number().int().positive().safe() };
export const attachmentFrames = [
  z.object({ op: z.literal("room_file_begin"), ...binding, name: z.string().max(200), size: written }),
  z.object({ op: z.literal("room_file_commit"), ...binding, transferId }),
  z.object({ op: z.literal("room_file_abort"), ...binding, transferId }),
] as const;
/** The one frame of the engine. It only names the transfer, so rooms and agent runs share it. */
const ackFrame = z.object({ op: z.literal("room_file_ack"), transferId, written: written.optional(), error: z.string().max(1000).optional() });
type Ack = z.infer<typeof ackFrame>;
type Link = ReturnType<RoomPeerHub["fileLink"]>;
type Attach = (source: RoomAttachment, name: string, mayWrite: () => boolean) => Promise<unknown>;

const dropped = () => new Error("The link to the room's gateway dropped during the transfer. Nothing was added. Try again.");
const unknownOutcome = () => new Error("The link to the room's gateway dropped while the file was being saved. It may already be in the room. Call room_file_attach again: if it was saved, the call returns the existing file.");
const membershipEnded = () => new Error("Room membership ended.");

class IncomingFile {
  private readonly queue: Buffer[] = [];
  private readonly abort = new AbortController();
  private received = 0;
  private written = 0;
  private committing = false;
  private wake?: () => void;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly connectionClosed = () => this.fail(dropped(), false);
  private readonly result: Promise<unknown>;
  readonly ready: Promise<void>;

  constructor(
    readonly link: Link,
    /** What the file belongs to. Only a commit or abort with the same key reaches it. */
    readonly key: string,
    readonly id: string,
    private readonly size: number,
    name: string,
    readonly mayWrite: () => boolean,
    attach: Attach,
    closed: () => void,
  ) {
    link.signal.addEventListener("abort", this.connectionClosed, { once: true });
    this.restartIdle();
    let ready: () => void;
    let failed: (error: unknown) => void;
    this.ready = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
    this.result = attach({ size, bytes: this.bytes(() => ready()) }, name, () => !this.abort.signal.aborted && mayWrite())
      .catch((error: unknown) => {
        failed(error);
        this.fail(error instanceof Error ? error : new Error("Could not save the room file."));
        throw error;
      }).finally(() => {
        clearTimeout(this.idle);
        link.signal.removeEventListener("abort", this.connectionClosed);
        closed();
      });
    // The staging write can fail before the sender requests commit.
    void this.result.catch(() => {});
  }

  private restartIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.fail(new Error("Room file transfer expired. Try again.")), IDLE_MS);
    this.idle.unref();
  }

  fail(error: Error, notify = true) {
    if (this.abort.signal.aborted) return;
    this.abort.abort(error);
    this.queue.length = 0;
    this.wake?.();
    if (notify) this.link.send({ op: "room_file_ack", transferId: this.id, error: error.message.slice(0, 1000) });
  }

  push(chunk: Buffer) {
    if (this.abort.signal.aborted) return;
    if (!this.mayWrite()) { this.fail(membershipEnded()); return; }
    if (this.committing || this.received === this.size || chunk.length !== Math.min(CHUNK_BYTES, this.size - this.received) ||
        this.received + chunk.length - this.written > WINDOW_BYTES) {
      this.fail(new Error("Invalid room file chunk."));
      return;
    }
    this.received += chunk.length;
    this.queue.push(chunk);
    this.restartIdle();
    this.wake?.();
  }

  async commit() {
    if (!this.mayWrite()) this.fail(membershipEnded());
    if (this.received !== this.size) this.fail(new Error("Room file transfer is incomplete."));
    this.committing = true;
    clearTimeout(this.idle);
    this.wake?.();
    return this.result;
  }

  private async *bytes(ready: () => void) {
    this.abort.signal.throwIfAborted();
    ready();
    while (true) {
      this.abort.signal.throwIfAborted();
      const chunk = this.queue.shift();
      if (chunk) {
        yield chunk;
        this.abort.signal.throwIfAborted();
        this.written += chunk.length;
        this.link.send({ op: "room_file_ack", transferId: this.id, written: this.written });
      } else {
        if (this.committing) return;
        await new Promise<void>((resolve) => { this.wake = resolve; });
      }
    }
  }
}

class OutgoingFile {
  private readonly stop = new AbortController();
  private sent = 0;
  private written = 0;
  private wake?: () => void;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(readonly link: Link) {}

  ack(frame: Ack) {
    if (frame.error !== undefined) this.stop.abort(new Error(frame.error));
    else if (frame.written !== undefined && frame.written > this.written && frame.written <= this.sent) {
      this.written = frame.written;
      this.watchProgress();
      this.wake?.();
    }
  }

  private watchProgress() {
    clearTimeout(this.timer);
    if (this.sent > this.written) {
      this.timer = setTimeout(() => this.stop.abort(dropped()), NO_PROGRESS_MS);
      this.timer.unref();
    }
  }

  async send(id: string, source: RoomAttachment, mayWrite: () => boolean, signal?: AbortSignal) {
    const stopped = AbortSignal.any([this.link.signal, this.stop.signal, ...(signal ? [signal] : [])]);
    const header = Buffer.from(id.replaceAll("-", ""), "hex");
    let interrupt: () => void;
    const interrupted = new Promise<false>((resolve) => {
      interrupt = () => { resolve(false); this.wake?.(); };
    });
    stopped.addEventListener("abort", interrupt!);
    const check = () => {
      if (this.link.signal.aborted) throw dropped();
      stopped.throwIfAborted();
      if (!mayWrite()) throw membershipEnded();
    };
    try {
      check();
      for await (const chunk of source.bytes) {
        check();
        if (chunk.length > CHUNK_BYTES || this.sent + chunk.length > source.size) throw new Error("File size changed during transfer.");
        if (!chunk.length) continue;
        const idle = this.sent === this.written;
        this.sent += chunk.length;
        if (idle) this.watchProgress();
        const sent = await Promise.race([this.link.binary(Buffer.concat([header, chunk])), interrupted]);
        check();
        if (!sent) throw dropped();
        // Leave space for a full chunk before the iterator reads from disk again.
        while (this.sent - this.written > WINDOW_BYTES - CHUNK_BYTES) {
          check();
          await new Promise<void>((resolve) => { this.wake = resolve; });
        }
      }
      while (this.written < this.sent) {
        check();
        await new Promise<void>((resolve) => { this.wake = resolve; });
      }
      check();
      if (this.sent !== source.size) throw new Error("File size changed during transfer.");
    } finally {
      clearTimeout(this.timer);
      stopped.removeEventListener("abort", interrupt!);
    }
  }
}

export type LinkedFileSend = {
  /** The begin request, without the size. */
  begin: RoomFrame;
  commit: (transferId: string) => RoomFrame;
  abort: (transferId: string) => RoomFrame;
};

const engines = new WeakMap<RoomPeerHub, LinkedFiles>();

/**
 * The chunk engine of one hub. Rooms and agent runs share it, because a hub has one binary handler.
 * Each user brings its own begin, commit and abort frames.
 */
export class LinkedFiles {
  private readonly incoming = new Map<string, IncomingFile>();
  private readonly outgoing = new WeakMap<AbortSignal, Map<string, OutgoingFile>>();

  static of(hub: RoomPeerHub): LinkedFiles {
    let engine = engines.get(hub);
    if (!engine) engines.set(hub, engine = new LinkedFiles(hub));
    return engine;
  }

  private constructor(private readonly hub: RoomPeerHub) {
    hub.onBinary((_peer, bytes, signal) => this.receiveBinary(bytes, signal));
    hub.onFileAck((_peer, frame, signal) => this.ack(frame, signal));
  }

  ack(frame: RoomFrame, signal: AbortSignal) {
    const ack = ackFrame.parse(frame);
    this.outgoing.get(signal)?.get(ack.transferId)?.ack(ack);
  }

  private receiveBinary(bytes: Buffer, signal: AbortSignal) {
    if (bytes.length < HEADER_BYTES) return;
    const transfer = this.incoming.get(bytes.toString("hex", 0, HEADER_BYTES));
    if (transfer?.link.signal === signal) transfer.push(bytes.subarray(HEADER_BYTES));
  }

  async begin(link: Link, key: string, file: { size: number; name: string }, mayWrite: () => boolean, attach: Attach) {
    roomAttachmentMetadata(file.name);
    const id = randomUUID();
    const slot = id.replaceAll("-", "");
    const transfer = new IncomingFile(link, key, id, file.size, file.name, mayWrite, attach, () => this.incoming.delete(slot));
    this.incoming.set(slot, transfer);
    await transfer.ready;
    return { transferId: id };
  }

  finish(key: string, transferId: string, abort: boolean, signal: AbortSignal) {
    const transfer = this.incoming.get(transferId.replaceAll("-", ""));
    if (transfer?.link.signal !== signal || transfer.key !== key) {
      if (!abort) throw new Error("File transfer is unavailable. Try again.");
      return;
    }
    if (abort) {
      transfer.fail(new Error("File transfer was cancelled."), false);
      return;
    }
    return transfer.commit();
  }

  prune() {
    for (const transfer of this.incoming.values()) {
      if (!transfer.mayWrite()) transfer.fail(membershipEnded());
    }
  }

  close() {
    for (const transfer of this.incoming.values()) transfer.fail(dropped(), false);
  }

  /** Sends one file. It returns the answer of the commit. */
  async send(peer: string, frames: LinkedFileSend, source: RoomAttachment, mayWrite: () => boolean, signal?: AbortSignal, onCommit?: () => void) {
    let link: Link;
    try {
      link = this.hub.fileLink(peer);
    } catch (error) {
      if (error instanceof PeerOfflineError) throw dropped();
      throw error;
    }
    if (!mayWrite() || signal?.aborted) throw membershipEnded();
    const begin = await link.request({ ...frames.begin, size: source.size }).catch((error: unknown) => {
      if (error instanceof PeerOfflineError) throw dropped();
      throw error;
    });
    const { transferId: id } = z.object({ transferId }).parse(begin);
    const outgoing = this.outgoing.get(link.signal) ?? new Map<string, OutgoingFile>();
    if (outgoing.has(id)) throw new Error("The room gateway reused an active file transfer ID.");
    this.outgoing.set(link.signal, outgoing);
    const transfer = new OutgoingFile(link);
    outgoing.set(id, transfer);
    let committing = false;
    try {
      await transfer.send(id, source, mayWrite, signal);
      if (link.signal.aborted) throw dropped();
      if (!mayWrite() || signal?.aborted) throw membershipEnded();
      return await link.request(frames.commit(id), COMMIT_MS, () => { committing = true; onCommit?.(); });
    } catch (error) {
      if (!committing) link.send(frames.abort(id));
      if (error instanceof PeerOfflineError) throw committing ? unknownOutcome() : dropped();
      throw error;
    } finally {
      outgoing.delete(id);
    }
  }
}

/** A room file goes to the gateway that hosts the room, bound to the membership of the agent. */
export async function sendRoomFile(hub: RoomPeerHub, peer: string, binding: { roomId: string; agent: string; generation: number },
  source: RoomAttachment, name: string, mayWrite: () => boolean, signal?: AbortSignal) {
  if (hub.peers().some((entry) => entry.key === peer && !entry.files)) {
    throw new Error("The room's gateway must be updated to receive files from linked agents.");
  }
  return LinkedFiles.of(hub).send(peer, {
    begin: { ...binding, op: "room_file_begin", name },
    commit: (transferId) => ({ ...binding, op: "room_file_commit", transferId }),
    abort: (transferId) => ({ ...binding, op: "room_file_abort", transferId }),
  }, source, mayWrite, signal);
}
