import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import { isCurrentFrame } from "./desktop-theme.js";
import type { DesktopUpdater } from "./updater.js";

export interface DesktopUpdateBridgeHost {
  attach(win: BrowserWindow, activeOrigin: () => string | undefined, updater: DesktopUpdater): void;
  capturePageState(timeoutMs?: number): Promise<{ path?: unknown; drafts?: unknown } | null>;
}

/** Connects the main-window IPC bridge (`mageDesktopUpdate`) to the desktop updater with frame/origin checks. */
export function createDesktopUpdateBridge(): DesktopUpdateBridgeHost {
  let activeWindow: BrowserWindow | undefined;
  let activeOriginFn: (() => string | undefined) | undefined;
  let unsubscribe: (() => void) | undefined;
  const pendingCaptures = new Map<string, (payload: { path?: unknown; drafts?: unknown } | null) => void>();

  function clearPending(): void {
    for (const resolve of pendingCaptures.values()) resolve(null);
    pendingCaptures.clear();
  }

  return {
    attach(win, activeOrigin, updater) {
      unsubscribe?.();
      clearPending();
      activeWindow = win;
      activeOriginFn = activeOrigin;
      const contents = win.webContents;
      let navigating = false;

      contents.on("did-start-navigation", (event) => {
        if (event.isMainFrame && !event.isSameDocument) {
          navigating = true;
          clearPending();
        }
      });
      contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
        if (isMainFrame) navigating = false;
      });
      contents.on("did-stop-loading", () => { navigating = false; });

      unsubscribe = updater.subscribe((state) => {
        if (win.isDestroyed() || contents.isDestroyed()) return;
        contents.send("desktop-update-state", state);
      });
      win.once("closed", () => {
        unsubscribe?.();
        unsubscribe = undefined;
        activeWindow = undefined;
        activeOriginFn = undefined;
        clearPending();
      });

      contents.ipc.handle("desktop-update", async (event, action: unknown) => {
        if (navigating || !isCurrentFrame(contents, event.senderFrame, activeOrigin())) return null;
        switch (action) {
          case "state": return updater.getState();
          case "check": await updater.check(); return updater.getState();
          case "update": await updater.update(); return updater.getState();
          case "cancel": updater.cancel(); return updater.getState();
          case "later": updater.later(); return updater.getState();
          case "open-card": updater.openCard(); return updater.getState();
          case "restart-now": await updater.restartNow(); return updater.getState();
          case "move-to-applications": await updater.moveToApplications(); return updater.getState();
          case "close": updater.close(); return updater.getState();
          case "arrival-played": updater.markArrivalPlayed(); return updater.getState();
          case "release-notes": updater.openReleaseNotes(); return null;
          case "take-drafts": return updater.takeDrafts();
          default: return null;
        }
      });

      contents.ipc.on("desktop-update-capture", (event, requestId: unknown, payload: unknown) => {
        if (typeof requestId !== "string" || !isCurrentFrame(contents, event.senderFrame, activeOrigin())) return;
        const resolve = pendingCaptures.get(requestId);
        if (!resolve) return;
        pendingCaptures.delete(requestId);
        if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
          resolve(payload as { path?: unknown; drafts?: unknown });
        } else {
          resolve(null);
        }
      });
    },

    capturePageState(timeoutMs = 2000) {
      const win = activeWindow;
      const contents = win?.webContents;
      const origin = activeOriginFn?.();
      if (!win || !contents || win.isDestroyed() || contents.isDestroyed() || !origin) {
        return Promise.resolve(null);
      }
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (pendingCaptures.delete(requestId)) resolve(null);
        }, timeoutMs);
        timer.unref?.();
        pendingCaptures.set(requestId, (payload) => {
          clearTimeout(timer);
          resolve(payload);
        });
        try {
          contents.send("desktop-update-capture-request", requestId);
        } catch {
          clearTimeout(timer);
          pendingCaptures.delete(requestId);
          resolve(null);
        }
      });
    },
  };
}
