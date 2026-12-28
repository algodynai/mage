import fs from "node:fs";
import path from "node:path";
import { app, autoUpdater as nativeAutoUpdater, BrowserWindow, dialog, Menu, nativeTheme, screen, session, shell, type MenuItem, type MenuItemConstructorOptions, type WebContents } from "electron";
import { attachContextMenu } from "./context-menu.js";
import { createDesktopTheme } from "./desktop-theme.js";
import { attachDesktopFolderPicker } from "./desktop-folder.js";
import { attachRendererErrorLog } from "./renderer-error-log.js";
import { attachDesktopExtensionUpdates } from "./desktop-extension-updates.js";
import { createDesktopUpdateBridge } from "./desktop-update.js";
import { createDevHome, seedDevHome } from "./dev-home.js";
import { errorPageUrl } from "./error-page.js";
import { readFixedGatewayPort, readFixedUiPort } from "./fixed-port.js";
import { chromeUserAgent, decideNavigation, decideWindowOpen, isOAuthFrame, isPermissionAllowed, SIGN_IN_FRAME } from "./links.js";
import { LogBuffer } from "./log-buffer.js";
import { createDevLaunchPlan, createPackagedLaunchPlan, type LaunchPlan, type LaunchPorts } from "./launch-plan.js";
import { preparePackagedHome } from "./packaged-env.js";
import { readSplashPreference, readWindowBounds, writeSplashPreference } from "./preferences.js";
import { fallbackPath, probeShellPath } from "./shell-path.js";
import { showSplash, type Splash, type SplashMode } from "./splash-view.js";
import { startStack } from "./stack.js";
import { createStackController } from "./stack-controller.js";
import { createDesktopUpdater, createElectronUpdateDriver, createLazyUpdateDriver, readActiveTurnsFile, type DesktopUpdater, type UpdateDriver } from "./updater.js";
import { fitWindowBounds, saveWindowBounds } from "./window-state.js";
import { attachWindowButtons, windowButtonPosition } from "./window-buttons.js";

const log = new LogBuffer(50);
let createPlan: ((ports: LaunchPorts) => LaunchPlan) | undefined;
const devHome = app.isPackaged ? undefined : createDevHome(process.env, process.argv.slice(2), app.getPath("appData"));
if (devHome) {
  console.log(`[desktop] MAGE_HOME=${devHome.home} (${devHome.mode})`);
  fs.mkdirSync(devHome.userData, { recursive: true });
  app.setPath("userData", devHome.userData);
  app.setPath("sessionData", devHome.userData);
}

const stackController = createStackController(() =>
  startStack({
    log,
    fixedGatewayPort: () => readFixedGatewayPort(devHome?.home ?? packagedHome!),
    fixedUiPort: () => readFixedUiPort(devHome?.home ?? packagedHome!),
    createPlan: (ports) => createPlan!(ports),
    onCrash: (reason) => !quitting && showError(reason),
  })
);
let mainWindow: BrowserWindow | null = null;
let quitting = false;
let attempt = 0;
let waitFirstScreen = false;
let setupMenuItem: MenuItem | null = null;
let packagedHome: string | undefined;
let updater: DesktopUpdater | undefined;
const updateBridge = createDesktopUpdateBridge();
let theme: ReturnType<typeof createDesktopTheme> | undefined;
let splash: Splash | undefined;

function invalidateAttempt(): void {
  attempt++;
  waitFirstScreen = false;
  if (setupMenuItem) setupMenuItem.enabled = false;
}
/** A packaged app runs one instance. The dev app keeps its own rules, so two worktrees can run side by side. */
const hasInstanceLock = !app.isPackaged || app.requestSingleInstanceLock();

/** The login shell takes 150 ms or more, so it starts now and runs while Electron and the window start. */
const shellPathProbe = app.isPackaged && hasInstanceLock
  ? probeShellPath({ parentEnv: process.env }).catch(() => fallbackPath(process.env.PATH))
  : undefined;

/** Packaged only: seed the home and read the login shell PATH once. Later restarts reuse the plan. */
let packagedReady: Promise<void> | null = null;
function preparePackagedPlan(): Promise<void> {
  packagedReady ??= (async () => {
    const home = preparePackagedHome(process.env, app.getPath("appData"));
    packagedHome = home;
    const shellPath = await shellPathProbe ?? fallbackPath(process.env.PATH);
    createPlan = (ports) =>
      createPackagedLaunchPlan(ports, {
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        home,
        shellPath,
        parentEnv: process.env,
      });
  })().catch((error: unknown) => {
    packagedReady = null;
    throw error;
  });
  return packagedReady;
}

function openExternal(url: string): void {
  void shell.openExternal(url);
}

function showError(reason: string): void {
  invalidateAttempt();
  theme?.showStartup();
  const covering = splash;
  void mainWindow?.loadURL(errorPageUrl(reason, log.tail())).catch(() => undefined).finally(() => covering?.remove());
}

const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webviewTag: false,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
} as const;

function createUpdater(userData: string): DesktopUpdater {
  // Packaged apps only check updates when the release build wrote app-update.yml.
  // Source runs opt in explicitly via MAGE_DESKTOP_UPDATE_FEED; packaged builds ignore that env var.
  const localFeedUrl = !app.isPackaged ? process.env.MAGE_DESKTOP_UPDATE_FEED?.trim() || undefined : undefined;
  const hasPackagedFeed = app.isPackaged && fs.existsSync(path.join(process.resourcesPath ?? "", "app-update.yml"));
  const enabled = Boolean(localFeedUrl) || hasPackagedFeed;
  const localFeed = Boolean(localFeedUrl);
  const logLine = (message: string) => console.log(message);
  const noopDriver: UpdateDriver = {
    on() {},
    checkForUpdates: async () => null,
    downloadUpdate: async () => {},
    cancelDownload() {},
    quitAndInstall() {},
  };
  const driver = enabled
    ? createLazyUpdateDriver(() => createElectronUpdateDriver({
        localFeedUrl,
        userData,
        nativeAutoUpdater,
        log: logLine,
        relaunchAndQuit: () => {
          app.relaunch({ args: process.argv.slice(1) });
          app.quit();
        },
      }))
    : noopDriver;
  return createDesktopUpdater({
    currentVersion: app.getVersion(),
    userData,
    enabled,
    localFeed,
    inApplications: !app.isPackaged || process.platform !== "darwin" || app.isInApplicationsFolder(),
    driver,
    readActiveWork: () => {
      const home = devHome?.home ?? packagedHome;
      return home ? readActiveTurnsFile(home) : [];
    },
    stopStack: () => stackController.stop(),
    restartStack: async () => {
      await startAndLoad("wait");
    },
    saveBounds: () => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(userData, mainWindow);
    },
    moveToApplications: async () => app.moveToApplicationsFolder(),
    capturePageState: () => updateBridge.capturePageState(),
    openExternal,
    log: logLine,
  });
}

function createWindow(userData: string, desktopTheme: ReturnType<typeof createDesktopTheme>, desktopUpdater: DesktopUpdater): BrowserWindow {
  const start = fitWindowBounds(readWindowBounds(userData), screen.getAllDisplays(), screen.getPrimaryDisplay());
  const win = new BrowserWindow({
    width: 1280, height: 860, ...start, titleBarStyle: "hiddenInset", trafficLightPosition: windowButtonPosition(1), backgroundColor: desktopTheme.background(),
    webPreferences: { ...SECURE_WEB_PREFERENCES, preload: path.join(import.meta.dirname, "theme-preload.cjs") },
  });
  const activeOrigin = () => mainWindow === win && !quitting ? stackController.current()?.uiOrigin : undefined;
  desktopTheme.attach(win, activeOrigin, () => {
    const firstScreen = waitFirstScreen;
    waitFirstScreen = false;
    return firstScreen;
  });
  attachDesktopFolderPicker(win, activeOrigin, (window, options) => dialog.showOpenDialog(window, options));
  attachDesktopExtensionUpdates(win, userData, activeOrigin);
  attachRendererErrorLog(win, userData, app.getVersion(), activeOrigin);
  updateBridge.attach(win, activeOrigin, desktopUpdater);
  attachWindowButtons(win);
  // Child windows (OAuth) must reach identity providers, so only the main window is pinned.
  win.webContents.on("will-navigate", (event, url) => {
    const decision = decideNavigation({ url, uiOrigin: stackController.current()?.uiOrigin ?? "" });
    if (decision === "allow") return;
    event.preventDefault();
    if (decision === "restart") void startAndLoad("wait");
    else if (decision === "system-browser") openExternal(url);
  });
  win.on("close", () => saveWindowBounds(userData, win));
  win.on("closed", () => {
    invalidateAttempt();
    mainWindow = null;
  });
  return win;
}

const oauthWindows = new WeakSet<WebContents>();

/** Handlers for every web contents, including OAuth and MCP app child windows. */
app.on("web-contents-created", (_event, contents) => {
  attachContextMenu(contents);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("did-create-window", (child, { frameName }) => {
    if (isOAuthFrame(frameName)) oauthWindows.add(child.webContents);
    if (frameName !== SIGN_IN_FRAME) return;
    // The callback redirects to the UI after it saves the session. The page cannot close the window itself,
    // because some Google pages cut the link between the two windows.
    // The window that opened it reloads to read the session: it gets no focus when the app is not in front.
    child.webContents.on("will-redirect", ({ url, isMainFrame }) => {
      if (!isMainFrame || decideNavigation({ url, uiOrigin: stackController.current()?.uiOrigin ?? "" }) !== "allow") return;
      child.close();
      contents.reload();
    });
  });
  contents.setWindowOpenHandler(({ url, frameName }) => {
    const decision = decideWindowOpen({ url, frameName });
    if (decision === "child-window") {
      return { action: "allow", overrideBrowserWindowOptions: { webPreferences: SECURE_WEB_PREFERENCES } };
    }
    if (decision === "system-browser") openExternal(url);
    return { action: "deny" };
  });
});

function installOAuthUserAgent(): void {
  // Renderer-initiated window.open navigations can ignore webContents.setUserAgent.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["*://*/*"] }, ({ webContents, requestHeaders }, callback) => {
    if (webContents && oauthWindows.has(webContents)) {
      const header = Object.keys(requestHeaders).find((name) => name.toLowerCase() === "user-agent");
      if (header) {
        callback({ requestHeaders: { ...requestHeaders, [header]: chromeUserAgent(requestHeaders[header], app.name) } });
        return;
      }
    }
    callback({});
  });
}

function installMenu(userData: string, splash: boolean): void {
  const restartSetup: MenuItemConstructorOptions = {
    id: "restart-setup",
    label: "Run setup again…",
    enabled: false,
    click: () => {
      const stack = stackController.current();
      if (stack && setupMenuItem?.enabled && !quitting) {
        void mainWindow?.loadURL(new URL("/setup?restart=1", stack.uiUrl).href).catch(() => undefined);
      }
    },
  };
  const splashOption: MenuItemConstructorOptions = {
    label: "Show Splash at Start",
    type: "checkbox",
    checked: splash,
    click: (item) => {
      try {
        writeSplashPreference(userData, item.checked);
      } catch {
        item.checked = !item.checked;
        console.error("[desktop] Cannot save the splash preference.");
      }
    },
  };
  const template: MenuItemConstructorOptions[] = [
    { label: app.name, submenu: [
      { role: "about" }, { type: "separator" }, restartSetup, splashOption, { type: "separator" },
      { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" },
      { role: "unhide" }, { type: "separator" }, { role: "quit" },
    ] },
    { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ];
  const menu = Menu.buildFromTemplate(template);
  setupMenuItem = menu.getMenuItemById("restart-setup");
  Menu.setApplicationMenu(menu);
}

function installPermissionHandlers(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, callback) => {
    callback(isPermissionAllowed(permission, contents.getURL(), stackController.current()?.uiOrigin ?? ""));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    isPermissionAllowed(permission, requestingOrigin, stackController.current()?.uiOrigin ?? "")
  );
}

async function startAndLoad(mode: SplashMode): Promise<void> {
  const win = mainWindow;
  if (!win || quitting) return;
  invalidateAttempt();
  const token = attempt;
  const isCurrent = () => token === attempt;
  try {
    splash?.remove();
    const cover = splash = showSplash(win, mode, SECURE_WEB_PREFERENCES);
    theme?.showStartup();
    if (devHome) {
      if (!createPlan) {
        const keyName = seedDevHome(devHome, process.env);
        createPlan = (ports) => createDevLaunchPlan(ports, devHome, process.env, keyName);
      }
    } else {
      await preparePackagedPlan();
    }
    if (!isCurrent()) return;
    const stack = await stackController.restart();
    if (!isCurrent()) return;
    waitFirstScreen = mode === "wait";
    const returnPath = updater?.takeReturnPath();
    const startUrl = returnPath ? new URL(returnPath, stack.uiUrl).href : stack.uiUrl;
    const appLoaded = win.loadURL(startUrl);
    // The full splash ends over a loaded app. The wait loader leaves at once, and the app fades in on its own.
    if (mode === "splash") {
      await appLoaded;
      if (!isCurrent()) return;
    }
    await Promise.all([appLoaded, cover.finish()]);
    if (!isCurrent()) return;
    waitFirstScreen = false;
    theme?.showApp();
    if (setupMenuItem) setupMenuItem.enabled = true;
  } catch (err) {
    if (isCurrent()) showError((err as Error).message);
  }
}

async function shutdown(): Promise<void> {
  if (quitting) return;
  quitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(app.getPath("userData"), mainWindow);
  invalidateAttempt();
  updater?.stop();
  updater?.prepareForQuit();
  await stackController.shutdown();
  if (updater?.shouldNormalQuit()) app.quit();
  else app.exit(0);
}

app.on("window-all-closed", () => void shutdown());
app.on("before-quit", (event) => {
  if (updater?.isAllowingNormalQuit()) return;
  if (quitting) return;
  event.preventDefault();
  void shutdown();
});
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

if (!hasInstanceLock) app.quit();

void app.whenReady().then(async () => {
  if (!hasInstanceLock) return;
  if (!app.isPackaged) app.dock?.setIcon(path.join(import.meta.dirname, "../resources/icon.png"));
  console.log("[desktop] ready");
  installPermissionHandlers();
  installOAuthUserAgent();
  const userData = app.getPath("userData");
  updater = createUpdater(userData);
  theme = createDesktopTheme(userData, nativeTheme);
  mainWindow = createWindow(userData, theme, updater);
  const fullSplash = readSplashPreference(userData);
  installMenu(userData, fullSplash);
  await startAndLoad(fullSplash ? "splash" : "wait");
  void updater.start();
});
