import type { BrowserWindow } from "electron";
import { isCurrentFrame, trackNavigation } from "./desktop-theme.js";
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
  const isNavigating = trackNavigation(contents);
  contents.ipc.handle("desktop-extension-updates", (event, action: unknown, value: unknown) => {
    if (isNavigating() || !isCurrentFrame(contents, event.senderFrame, activeOrigin())) return undefined;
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
