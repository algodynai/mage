export async function writeReplyClipboard(content: {
  html: string;
  plain: string;
}): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([content.html], { type: "text/html" }),
        "text/plain": new Blob([content.plain], { type: "text/plain" }),
      }),
    ]);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(content.plain);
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
