import path from "node:path";
import { WebContentsView, type BrowserWindow } from "electron";
import { readEnv } from "@mage/shared/config-path";

const SPLASH_PATH = path.join(import.meta.dirname, "splash/splash.html");

export type SplashMode = "splash" | "wait";

export interface Splash {
  /** Plays the exit and shows the app below. Resolves at once when the splash is already gone. */
  finish(): Promise<void>;
  remove(): void;
}

/** The app below the splash has the keyboard focus. Keys must not type or send there, but the window shortcuts work. */
function blockHiddenInput(event: Electron.Event, input: Electron.Input): void {
  if ((input.meta || input.control) && ["q", "w", "h", "m"].includes(input.key.toLowerCase())) return;
  event.preventDefault();
}

/**
 * Shows the splash in its own view above the window's page, so the app can load and settle behind it.
 * The view is transparent: the splash page draws the backdrop and fades it out at the end.
 */
export function showSplash(win: BrowserWindow, mode: SplashMode, webPreferences: Electron.WebPreferences): Splash {
  const view = new WebContentsView({ webPreferences });
  const contents = view.webContents;
  let gone = () => {};
  const removed = new Promise<void>((resolve) => { gone = resolve; });
  let active = true;
  const fit = () => {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  const remove = () => {
    if (!active) return;
    active = false;
    gone();
    win.removeListener("resize", fit);
    win.removeListener("closed", remove);
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(view);
      win.webContents.removeListener("before-input-event", blockHiddenInput);
      // A click on the splash took the keyboard focus from the app. On macOS focus() also raises the window,
      // so do not call it while the user works in another app.
      if (win.isFocused()) win.webContents.focus();
    }
    if (!contents.isDestroyed()) contents.close();
  };
  view.setBackgroundColor("#00000000");
  fit();
  win.on("resize", fit);
  // Electron does not close the page of a child view together with its window.
  win.once("closed", remove);
  contents.once("render-process-gone", remove);
  win.contentView.addChildView(view);
  win.webContents.on("before-input-event", blockHiddenInput);
  const loaded = contents.loadFile(SPLASH_PATH, { query: { mode } }).then(() => true, () => false);

  async function play(): Promise<void> {
    if (!(await loaded) || !active) return;
    await contents.executeJavaScript("window.mageSplash.finish().then(revealApp)").catch(() => undefined);
    if (!active || readEnv("SPLASH_STATS") !== "1") return;
    const stats = await contents.executeJavaScript("window.mageSplash.stats()").catch(() => null);
    if (stats) console.log("[desktop] splash stats", JSON.stringify(stats));
  }

  return {
    async finish() {
      await Promise.race([play(), removed]);
      remove();
    },
    remove,
  };
}
