import type { BrowserWindow } from "electron";
import { isCurrentFrame } from "./desktop-theme.js";
import {
  readDismissedExtensionUpdates,
  sanitizeDismissedExtensionUpdates,
  writeDismissedExtensionUpdates,
} from "./preferences.js";

export function attachDesktopExtensionUpdates(
  win: BrowserWindow,
  userData: string,
  activeOrigin: () => string | undefined,
): void {
  const contents = win.webContents;
  let navigating = false;
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) navigating = true;
  });
  contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
    if (isMainFrame) navigating = false;
  });
  contents.on("did-stop-loading", () => { navigating = false; });
  contents.ipc.handle("desktop-extension-updates", (event, action: unknown, value: unknown) => {
    if (navigating || !isCurrentFrame(contents, event.senderFrame, activeOrigin())) return undefined;
    if (action === "get") return readDismissedExtensionUpdates(userData);
    if (action === "set") {
      const next = sanitizeDismissedExtensionUpdates(value);
      try {
        writeDismissedExtensionUpdates(userData, next);
      } catch {
        console.error("[desktop] Cannot save dismissed extension updates.");
      }
      return next;
    }
    return undefined;
  });
}
