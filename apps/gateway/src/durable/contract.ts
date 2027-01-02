import { z } from "zod";
import { marked } from "marked";
import { visualSource } from "@mage/shared/ui-fence";
import { localUserName } from "../local-user/profile.js";
import { FileAttachmentSchema, SendMessageRequestSchema, type Answered, type ChatAnswer, type FileAttachment } from "@mage/shared";
export { isDurableChatId, targetsDurableMain } from "@mage/shared";

export type WebSender = { id: string; name: string };
export type DurableWebInput = { message: string; clientSendId: string; attachments?: FileAttachment[]; answer?: ChatAnswer };

const WebAttachmentsSchema = FileAttachmentSchema.array().optional();

const ANSWER_VALUES_MAX_BYTES = 32 * 1024;
const ChatAnswerSchema = z.object({
  to: z.object({ message: z.string().min(1) }),
  values: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .refine((values) => Buffer.byteLength(JSON.stringify(values)) <= ANSWER_VALUES_MAX_BYTES),
}).optional();

export type DurableWebRequest = {
  clientSendId?: unknown;
  message?: unknown;
  projectId?: unknown;
  turnId?: unknown;
  attachments?: unknown;
  answer?: unknown;
};

export function isDurableStopCommand(message: unknown): boolean {
  return typeof message === "string" && /^\/(stop|abort)$/.test(message.trim());
}

export function parseDurableWebSend(input: DurableWebRequest, options?: {
  allowAttachments?: boolean;
  /** Only a caller that saves the record can take an answer. Other callers refuse it. */
  allowAnswer?: boolean;
}):
  | { ok: true; input: DurableWebInput }
  | { ok: true; stop: true }
  | { ok: false; error: string } {
  if (input.projectId !== undefined || input.turnId !== undefined) {
    return { ok: false, error: "Durable Main does not support project chats or desktop turn IDs." };
  }
  if (options?.allowAttachments === false && input.attachments !== undefined &&
    (!Array.isArray(input.attachments) || input.attachments.length > 0)) {
    return { ok: false, error: "Durable Main does not support attachments." };
  }
  const attachments = WebAttachmentsSchema.safeParse(input.attachments);
  if (!attachments.success) return { ok: false, error: "Attachments must be an array of files with a path and MIME type." };
  const answer = ChatAnswerSchema.safeParse(input.answer);
  if (input.answer !== undefined) {
    if (!options?.allowAnswer) return { ok: false, error: "This send does not support answers." };
    if (!answer.success) return { ok: false, error: "An answer needs a message ID and at most 32 KB of simple values." };
    if (isDurableStopCommand(input.message)) return { ok: false, error: "An answer cannot be a stop command." };
  }
  if (isDurableStopCommand(input.message)) return { ok: true, stop: true };
  const parsed = SendMessageRequestSchema.required({ clientSendId: true }).safeParse({
    message: input.message,
    clientSendId: input.clientSendId,
  });
  if (!parsed.success) return { ok: false, error: "Supply a message and a valid clientSendId." };
  return { ok: true, input: { ...parsed.data, attachments: attachments.data, answer: answer.data } };
}

export function durableWebSender(auth: { user: { name?: string }; session: { userId: string } } | null): WebSender {
  return auth ? { id: auth.session.userId, name: auth.user.name || "Web user" } : { id: "local", name: localUserName() ?? "Local user" };
}

export class DurableAttachmentError extends Error {
  constructor() {
    super("Attachment is missing or outside the inbound media directory.");
  }
}

export class ThreadError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    /** The saved record, when the refused send answers a reply that has one. */
    readonly answered?: Answered,
  ) {
    super(message);
  }
}

/** The web app draws a fence of the top level only, so a quoted or listed one is an example. */
export function hasDrawnBlock(text: string) {
  return marked.lexer(text).some((token) => visualSource(token) !== undefined);
}
