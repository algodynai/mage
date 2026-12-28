import fs from "node:fs/promises";
import path from "node:path";
import { getUserSessionsPath } from "@mage/extension-multi-user/isolation";
import { z } from "zod";
import { writeJsonAtomic } from "../util/atomic-write.js";
import { serializeByKey } from "../util/serialize.js";

const timestamp = z.number().int().nonnegative();
const seenAtSchema = z.custom<Record<string, number>>((value) =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.values(value).every((mark) => timestamp.safeParse(mark).success));
const conversationsSchema = z.object({
  baselineAt: timestamp,
  // Agent ID, then thread ID, or "" for Main.
  seenAt: z.custom<Record<string, Record<string, number>>>((value) =>
    !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every((marks) => seenAtSchema.safeParse(marks).success)),
});
const stateSchema = z.object({ baselineAt: timestamp, seenAt: seenAtSchema, conversations: conversationsSchema.optional() });
export const agentReadSchema = z.object({
  agentId: z.string().min(1), seenAt: timestamp, thread: z.string().min(1).nullable().optional(),
});
const writes = new Map<string, Promise<void>>();

const own = <Value>(record: Record<string, Value>, key: string) => Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Reads the marks of a user and moves one of them. A `mark` with `thread` moves only the mark of that
 * conversation. `conversations` asks for the baseline of the conversation marks.
 */
export function agentReadState(
  dataDir: string, userId?: string, mark?: z.infer<typeof agentReadSchema>, conversations = false,
) {
  if (userId !== undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(userId)) throw new Error("Invalid user id");
  const file = path.join(path.dirname(getUserSessionsPath(userId, dataDir)), "agent-read.json");
  return serializeByKey(writes, file, async () => {
    const saved = await fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const state: z.infer<typeof stateSchema> = saved === undefined
      ? { baselineAt: Date.now(), seenAt: {} }
      : stateSchema.parse(JSON.parse(saved));
    let changed = saved === undefined;
    if ((conversations || mark?.thread !== undefined) && !state.conversations) {
      state.conversations = { baselineAt: Date.now(), seenAt: {} };
      changed = true;
    }
    if (mark?.thread !== undefined) {
      const marks = state.conversations!.seenAt;
      const agent = own(marks, mark.agentId) ?? {};
      const thread = mark.thread ?? "";
      if (mark.seenAt > (own(agent, thread) ?? 0)) {
        state.conversations!.seenAt = { ...marks, [mark.agentId]: { ...agent, [thread]: mark.seenAt } };
        changed = true;
      }
    } else if (mark && mark.seenAt > (own(state.seenAt, mark.agentId) ?? 0)) {
      state.seenAt = { ...state.seenAt, [mark.agentId]: mark.seenAt };
      changed = true;
    }
    if (changed) await writeJsonAtomic(file, state);
    return state;
  });
}

export function agentSeenAt(read: z.infer<typeof stateSchema>, agentId: string) {
  return Math.max(own(read.seenAt, agentId) ?? 0, read.baselineAt);
}

export function conversationSeenAt(read: z.infer<typeof stateSchema>, agentId: string, thread: string | null) {
  const { baselineAt = 0, seenAt = {} } = read.conversations ?? {};
  return Math.max(own(own(seenAt, agentId) ?? {}, thread ?? "") ?? 0, baselineAt);
}
