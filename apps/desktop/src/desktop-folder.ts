import type { BrowserWindow, OpenDialogOptions, OpenDialogReturnValue } from "electron";
import { isCurrentFrame, trackNavigation } from "./desktop-theme.js";

export function attachDesktopFolderPicker(
  win: BrowserWindow,
  activeOrigin: () => string | undefined,
  showOpenDialog: (win: BrowserWindow, options: OpenDialogOptions) => Promise<OpenDialogReturnValue>,
): void {
  const contents = win.webContents;
  let navigation = 0;
  const isNavigating = trackNavigation(contents, () => { navigation++; });
  contents.ipc.handle("desktop-folder", async (event) => {
    const origin = activeOrigin();
    const frame = event.senderFrame;
    if (isNavigating() || !isCurrentFrame(contents, frame, origin)) return null;
    const generation = navigation;
    const result = await showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || generation !== navigation || origin !== activeOrigin() ||
        !isCurrentFrame(contents, frame, origin)) return null;
    return result.filePaths[0] ?? null;
  });
}
