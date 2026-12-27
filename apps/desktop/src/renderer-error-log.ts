import fs from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { isCurrentFrame } from "./desktop-theme.js";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024;

/** Keeps renderer errors of the main window in `<userData>/logs/renderer-errors.log`. Nothing leaves the computer. */
export function attachRendererErrorLog(
  win: BrowserWindow,
  userData: string,
  version: string,
  activeOrigin: () => string | undefined,
): void {
  const folder = path.join(userData, "logs");
  const file = path.join(folder, "renderer-errors.log");

  function append(record: Record<string, unknown> & { stack?: string[] }): void {
    const entry = { time: new Date().toISOString(), version, ...record };
    let line = JSON.stringify(entry) + "\n";
    while (Buffer.byteLength(line) > MAX_LINE_BYTES && entry.stack?.length) {
      entry.stack = entry.stack.slice(0, -1);
      line = JSON.stringify(entry) + "\n";
    }
    try {
      fs.mkdirSync(folder, { recursive: true });
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) {
        fs.renameSync(file, path.join(folder, "renderer-errors.1.log"));
      }
      fs.appendFileSync(file, line);
    } catch {
      console.error("[desktop] Cannot write the renderer error log.");
    }
  }

  const contents = win.webContents;
  contents.ipc.on("desktop-renderer-error", (event, value: unknown) => {
    if (!isCurrentFrame(contents, event.senderFrame, activeOrigin())) return;
    if (typeof value !== "object" || value === null) return;
    const { source, name, message, stack, page } = value as Record<string, unknown>;
    // The page sends these fields only. Copy them by name and cap each, so no other data reaches the file.
    // A character can take 6 bytes in JSON, so these caps keep a record without frames below the line limit.
    const text = (field: unknown, cap = 100) => typeof field === "string" ? field.slice(0, cap) : undefined;
    append({
      source: text(source),
      name: text(name),
      message: text(message, 1000),
      stack: Array.isArray(stack) ? stack.filter((frame) => typeof frame === "string") : undefined,
      page: text(page),
    });
  });
  contents.on("render-process-gone", (_event, { reason, exitCode }) => {
    append({ source: "render-process-gone", reason, exitCode });
  });
}
