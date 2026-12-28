import type { BrowserWindow, WebContents, WebFrameMain } from "electron";
import { isThemeChoice, readThemePreference, writeThemePreference, type ThemeChoice } from "./preferences.js";

type NativeTheme = Pick<Electron.NativeTheme, "themeSource" | "shouldUseDarkColors" | "on" | "removeListener">;

export function startupColor(choice: ThemeChoice | undefined, systemDark: boolean): string {
  const dark = choice === "dark" || (choice !== "light" && systemDark);
  return dark ? "#000000" : "#ffffff";
}

/** The `--canvas` colors of apps/web/index.html. The window shows this color at its edges during a fast resize. */
function appColor(choice: ThemeChoice | undefined, systemDark: boolean): string {
  return startupColor(choice, systemDark) === "#000000" ? "#0b0b0b" : "#f7f7f5";
}

export function isCurrentFrame(contents: WebContents, frame: WebFrameMain | null, origin: string | undefined): boolean {
  if (!origin || !frame || frame.detached || frame !== contents.mainFrame || frame.origin !== origin) return false;
  return URL.parse(frame.url)?.origin === origin && URL.parse(contents.getURL())?.origin === origin;
}

export function trackNavigation(contents: WebContents, onStart?: () => void): () => boolean {
  let navigating = false;
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      navigating = true;
      onStart?.();
    }
  });
  contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
    if (isMainFrame) navigating = false;
  });
  contents.on("did-stop-loading", () => { navigating = false; });
  return () => navigating;
}

export function createDesktopTheme(userData: string, nativeTheme: NativeTheme) {
  let savedPreference = readThemePreference(userData);
  let preference = savedPreference;
  nativeTheme.themeSource = preference ?? "system";
  let appShown = false;
  let updateBackground = () => {};
  const background = () => (appShown ? appColor : startupColor)(preference, nativeTheme.shouldUseDarkColors);
  const show = (app: boolean) => {
    appShown = app;
    updateBackground();
  };

  function attach(win: BrowserWindow, activeOrigin: () => string | undefined, takeWaitFirstScreen: () => boolean): void {
    const contents = win.webContents;
    updateBackground = () => win.setBackgroundColor(background());
    nativeTheme.on("updated", updateBackground);
    win.once("closed", () => {
      nativeTheme.removeListener("updated", updateBackground);
      updateBackground = () => {};
    });

    const isNavigating = trackNavigation(contents);
    contents.ipc.on("desktop-theme", (event, action: unknown, choice: unknown) => {
      if (isNavigating() || !isCurrentFrame(contents, event.senderFrame, activeOrigin())) {
        event.returnValue = null;
        return;
      }
      if (action === "wait-first-screen") {
        event.returnValue = takeWaitFirstScreen();
        return;
      }
      if ((action !== "load" && action !== "save") || !isThemeChoice(choice)) {
        event.returnValue = null;
        return;
      }
      const next = action === "load" && preference !== undefined ? preference : choice;
      if (savedPreference !== next) {
        try {
          writeThemePreference(userData, next);
          savedPreference = next;
        } catch {
          console.error("[desktop] Cannot save the theme preference.");
        }
      }
      if (preference !== next) {
        preference = next;
        nativeTheme.themeSource = next;
        updateBackground();
      }
      event.returnValue = next;
    });
  }

  return {
    attach,
    background,
    /** Use the backdrop of the splash and the error page. */
    showStartup: () => show(false),
    /** Use the canvas of the app. */
    showApp: () => show(true),
  };
}
