type ReplyContent = { html: string; plain: string };

/** Content that is still on its way is written as promises, so that the write starts in the click. */
export async function writeReplyClipboard(content: ReplyContent | Promise<ReplyContent>): Promise<boolean> {
  const blob = (type: string, part: keyof ReplyContent) => {
    const make = (ready: ReplyContent) => new Blob([ready[part]], { type });
    if (!(content instanceof Promise)) return make(content);
    const pending = content.then(make);
    pending.catch(() => {});
    return pending;
  };
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": blob("text/html", "html"),
        "text/plain": blob("text/plain", "plain"),
      }),
    ]);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText((await content).plain);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Writes text that is still on its way. Call it during the click: Safari refuses a write
 * that starts after the fetch.
 */
export async function writePendingText(pending: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(await pending);
  const blob = pending.then((text) => new Blob([text], { type: "text/plain" }));
  blob.catch(() => {});
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  await pending;
}
