import { uploadRoomFile, type RoomRef } from "../api/rooms";
import type { PendingFile } from "./chat-runtime";

/** The room file of each upload, outside the pages: a failed reply of Open loops stays over a page change. */
const uploaded = new WeakMap<PendingFile, string>();

export class RoomUploadError extends Error {
  /** `partial`: the other files are in the room files. */
  constructor(message: string, readonly partial: boolean) {
    super(message);
  }
}

/** Uploads the pending files of a message to its room. A retry uploads only those that are not there yet. */
export async function uploadRoomAttachments(room: RoomRef, files: PendingFile[]): Promise<{ fileId: string }[]> {
  const results = await Promise.allSettled(files.map(async (item) => {
    const fileId = uploaded.get(item) ?? (await uploadRoomFile(room, item.file)).id;
    uploaded.set(item, fileId);
    return { fileId };
  }));
  const failed = files.filter((_, index) => results[index]?.status === "rejected");
  if (failed.length) {
    throw new RoomUploadError(`Could not upload ${failed.map(({ name }) => name).join(", ")}.`, failed.length < files.length);
  }
  return results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
}
