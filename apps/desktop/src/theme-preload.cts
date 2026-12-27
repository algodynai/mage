import { contextBridge, ipcRenderer, webFrame } from "electron";

if (process.isMainFrame && location.protocol === "http:") {
  contextBridge.exposeInMainWorld("mageDesktopErrorLog", {
    report: (record: unknown) => ipcRenderer.send("desktop-renderer-error", record),
  });
  contextBridge.exposeInMainWorld("mageDesktopFolder", {
    choose: () => ipcRenderer.invoke("desktop-folder"),
  });
  contextBridge.exposeInMainWorld("mageDesktopExtensionUpdates", {
    getDismissed: () => ipcRenderer.invoke("desktop-extension-updates", "get"),
    setDismissed: (dismissed: unknown) => ipcRenderer.invoke("desktop-extension-updates", "set", dismissed),
  });
  contextBridge.exposeInMainWorld("mageDesktopTheme", {
    load: (choice: unknown) => ipcRenderer.sendSync("desktop-theme", "load", choice),
    takeWaitFirstScreen: () => ipcRenderer.sendSync("desktop-theme", "wait-first-screen") === true,
    save: (choice: unknown) => ipcRenderer.sendSync("desktop-theme", "save", choice),
  });
  contextBridge.exposeInMainWorld("mageDesktopUpdate", {
    getState: () => ipcRenderer.invoke("desktop-update", "state"),
    subscribe: (listener: (state: unknown) => void) => {
      const handler = (_event: unknown, state: unknown) => listener(state);
      ipcRenderer.on("desktop-update-state", handler);
      return () => ipcRenderer.removeListener("desktop-update-state", handler);
    },
    check: () => ipcRenderer.invoke("desktop-update", "check"),
    update: () => ipcRenderer.invoke("desktop-update", "update"),
    cancel: () => ipcRenderer.invoke("desktop-update", "cancel"),
    later: () => ipcRenderer.invoke("desktop-update", "later"),
    openCard: () => ipcRenderer.invoke("desktop-update", "open-card"),
    restartNow: () => ipcRenderer.invoke("desktop-update", "restart-now"),
    moveToApplications: () => ipcRenderer.invoke("desktop-update", "move-to-applications"),
    close: () => ipcRenderer.invoke("desktop-update", "close"),
    markArrivalPlayed: () => ipcRenderer.invoke("desktop-update", "arrival-played"),
    openReleaseNotes: () => ipcRenderer.invoke("desktop-update", "release-notes"),
    takeDrafts: () => ipcRenderer.invoke("desktop-update", "take-drafts"),
    onCaptureRequest: (collector: () => unknown) => {
      const handler = (_event: unknown, requestId: unknown) => {
        if (typeof requestId !== "string") return;
        let payload: unknown = null;
        try { payload = collector(); } catch { payload = null; }
        ipcRenderer.send("desktop-update-capture", requestId, payload);
      };
      ipcRenderer.on("desktop-update-capture-request", handler);
      return () => ipcRenderer.removeListener("desktop-update-capture-request", handler);
    },
  });

  // Page zoom changes the CSS viewport, so it fires resize. The web shell sizes the space it
  // keeps for the native window buttons with --desktop-zoom; the main process moves the buttons.
  let zoom = 0;
  const syncZoom = () => {
    const next = webFrame.getZoomFactor();
    if (next === zoom || !document.documentElement) return;
    zoom = next;
    document.documentElement.style.setProperty("--desktop-zoom", String(next));
    ipcRenderer.send("desktop-window-buttons");
  };
  window.addEventListener("resize", syncZoom);
  document.addEventListener("DOMContentLoaded", syncZoom);
}
