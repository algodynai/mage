/** The read rules that the Open loops list and the sidebar list share. */

/** A private conversation: its newest finished reply is newer than the read time, and nothing runs in it. */
export function unreadReply(
  { running, finishedReply }: { running?: boolean; finishedReply?: { at: number } }, seenAt: number,
) {
  return !running && !!finishedReply && finishedReply.at > seenAt;
}

/**
 * A room or a thread: the message is after the read mark. In a thread it is also newer than the thread baseline of
 * the person in that room.
 */
export function unreadRoomMessage(
  message: { seq: number; timestamp: number } | undefined, readSeq: number, baselineAt = 0,
) {
  return !!message && message.seq > readSeq && message.timestamp > baselineAt;
}
