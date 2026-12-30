import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BeforeSendResponse, BrowserWindowConstructorOptions, MenuItemConstructorOptions, WebContents, WebRequestFilter } from "electron";
import type { Stack, StackHooks } from "./stack.js";
import { RESTART_URL } from "./links.js";

type PopupOpener = EventEmitter & Pick<WebContents, "setWindowOpenHandler">;
type RequestListener = (details: { webContents: object; requestHeaders: Record<string, string> }, respond: (response: BeforeSendResponse) => void) => void;

const storage = vi.hoisted(() => ({ root: "", packaged: true, resourcesPath: "", inApplications: true }));
const mockUpdater = vi.hoisted(() => ({
  on: vi.fn(),
  checkForUpdates: vi.fn(async () => null as { updateInfo: { version: string } } | null),
  downloadUpdate: vi.fn(async () => {}),
  quitAndInstall: vi.fn(),
  autoDownload: true,
  autoInstallOnAppQuit: false,
  allowPrerelease: true,
  forceDevUpdateConfig: false,
  setFeedURL: vi.fn(),
  logger: null as unknown,
}));
const nativeAutoUpdater = vi.hoisted(() => ({ on: vi.fn() }));
const desktop = vi.hoisted(() => ({
  options: vi.fn(),
  setPath: vi.fn(),
  whenReady: vi.fn(async () => {}),
  menu: vi.fn((template: MenuItemConstructorOptions[]) => ({
    popup: (): void => desktop.popup(template),
    getMenuItemById: (id: string) => (template[0].submenu as MenuItemConstructorOptions[]).find((item) => item.id === id),
  })),
  loadFile: vi.fn<(_file: string, _options: { query: { mode: string } }) => Promise<void>>(),
  loadURL: vi.fn<(_url: string) => Promise<void>>(),
  execute: vi.fn<(_code: string) => Promise<void>>(),
  popup: vi.fn(),
  themeMessage: vi.fn<(name: string, listener: (event: { senderFrame: unknown; returnValue?: unknown }, action: string) => void) => void>(),
  ipcHandle: vi.fn<(name: string, listener: (event: { senderFrame: unknown }, action: string) => unknown) => void>(),
  ipcSend: vi.fn(),
  offNavigation: vi.fn(),
  onNavigation: vi.fn<(name: string, listener: (event: { preventDefault(): void }, url: string) => void) => void>(),
  onWindowEvent: vi.fn<(name: string, listener: () => void) => void>(),
  onAppEvent: vi.fn<(name: string, listener: (event: { preventDefault(): void }, contents?: PopupOpener) => void) => void>(),
  onBeforeSendHeaders: vi.fn<(filter: WebRequestFilter, listener: RequestListener) => void>(),
  exit: vi.fn(),
  quit: vi.fn(),
  relaunch: vi.fn(),
  normalBounds: vi.fn(() => ({ x: 120, y: 80, width: 1000, height: 700 })),
  addSplash: vi.fn(),
  removeSplash: vi.fn(),
  closeSplash: vi.fn(),
  background: vi.fn<(color: string) => void>(),
  probe: vi.fn(async () => "/usr/bin"),
  start: vi.fn<(hooks: StackHooks) => { ready: Promise<Stack>; stop: Stack["stop"] }>(),
}));

vi.mock("electron", () => ({
  app: {
    name: "Mage",
    get isPackaged() { return storage.packaged; },
    getVersion: () => "0.31.1",
    isInApplicationsFolder: () => storage.inApplications,
    moveToApplicationsFolder: () => true,
    setPath: desktop.setPath,
    requestSingleInstanceLock: () => true,
    getPath: (name: string) => path.join(storage.root, name),
    on: desktop.onAppEvent,
    exit: desktop.exit,
    quit: desktop.quit,
    relaunch: desktop.relaunch,
    whenReady: desktop.whenReady,
  },
  autoUpdater: nativeAutoUpdater,
  BrowserWindow: class {
    static fromWebContents = () => null;
    constructor(options: BrowserWindowConstructorOptions) { desktop.options(options); }
    on = desktop.onWindowEvent;
    once = vi.fn();
    isDestroyed = () => false;
    isFocused = () => true;
    removeListener = vi.fn();
    getNormalBounds = desktop.normalBounds;
    getContentSize = () => [1000, 700];
    setBackgroundColor = desktop.background;
    contentView = { addChildView: desktop.addSplash, removeChildView: desktop.removeSplash };
    loadURL = desktop.loadURL;
    webContents = {
      on: desktop.onNavigation, removeListener: desktop.offNavigation, focus: vi.fn(),
      isDestroyed: () => false,
      send: desktop.ipcSend,
      ipc: { on: desktop.themeMessage, handle: desktop.ipcHandle },
      mainFrame: uiFrame, getURL: () => uiUrl,
    };
  },
  WebContentsView: class {
    setBounds = vi.fn();
    setBackgroundColor = vi.fn();
    webContents = {
      once: vi.fn(), isDestroyed: () => false, close: desktop.closeSplash,
      loadFile: desktop.loadFile, executeJavaScript: desktop.execute,
    };
  },
  nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), removeListener: vi.fn() },
  Menu: { buildFromTemplate: desktop.menu, setApplicationMenu: vi.fn() },
  session: { defaultSession: {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    webRequest: { onBeforeSendHeaders: desktop.onBeforeSendHeaders },
  } },
  shell: { openExternal: vi.fn() },
  screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
}));
vi.mock("electron-updater", () => ({
  autoUpdater: mockUpdater,
  CancellationToken: class { cancel = vi.fn(); },
}));
vi.mock("./shell-path.js", () => ({ probeShellPath: desktop.probe }));
vi.mock("./stack.js", () => ({ startStack: desktop.start }));

const display = { workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const uiUrl = "http://127.0.0.1:3000";
const uiFrame = { url: uiUrl, origin: uiUrl, detached: false };

function takeWaitFirstScreen(): unknown {
  const listener = desktop.themeMessage.mock.calls.find(([name]) => name === "desktop-theme")![1];
  const event: { senderFrame: unknown; returnValue?: unknown } = { senderFrame: uiFrame };
  listener(event, "wait-first-screen");
  return event.returnValue;
}
const stop = async () => {};
const stack = { uiUrl, uiOrigin: uiUrl, stop };
const signals = ["SIGINT", "SIGTERM"] as const;
let previous: Set<NodeJS.SignalsListener>;

beforeEach(async () => {
  storage.packaged = true;
  vi.resetModules();
  vi.clearAllMocks();
  desktop.loadFile.mockReset().mockResolvedValue(undefined);
  desktop.loadURL.mockReset().mockResolvedValue(undefined);
  desktop.execute.mockReset().mockResolvedValue(undefined);
  desktop.start.mockReset().mockImplementation(() => ({ ready: Promise.resolve(stack), stop }));
  storage.root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-start-"));
  vi.stubEnv("HOME", path.join(storage.root, "home"));
  vi.stubEnv("MAGE_HOME", path.join(storage.root, "mage"));
  vi.stubEnv("MAGE_SPLASH_STATS", "");
  vi.stubEnv("MAGE_DESKTOP_FRESH", undefined);
  await fs.mkdir(process.env.HOME!);
  previous = new Set(signals.flatMap((signal) => process.listeners(signal)));
});

afterEach(async () => {
  for (const signal of signals) {
    for (const listener of process.listeners(signal)) {
      if (!previous.has(listener)) process.off(signal, listener);
    }
  }
  vi.unstubAllEnvs();
  await fs.rm(storage.root, { recursive: true, force: true });
});

function appMenu(): MenuItemConstructorOptions[] {
  return desktop.menu.mock.calls[0][0][0].submenu as MenuItemConstructorOptions[];
}

function setupItem(): MenuItemConstructorOptions {
  return appMenu().find((item) => item.label === "Run setup again…")!;
}

it("uses a Chrome user agent only in OAuth child windows", async () => {
  const setWindowOpenHandler = vi.fn<WebContents["setWindowOpenHandler"]>();
  const opener = Object.assign(new EventEmitter(), { setWindowOpenHandler });
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const contentsCreated = desktop.onAppEvent.mock.calls.find(([name]) => name === "web-contents-created")![1];
  contentsCreated({ preventDefault: vi.fn() }, opener);
  const open = setWindowOpenHandler.mock.calls[0][0];
  const desktopUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mage/1.2.3 Chrome/154.0.0.0 Electron/45.0.0 Safari/537.36";

  function openChild(url: string, frameName: string): object {
    const details = { url, frameName, features: "", disposition: "new-window" as const, referrer: { url: uiUrl, policy: "default" } };
    expect(open(details).action).toBe("allow");
    const webContents = { on: vi.fn() };
    opener.emit("did-create-window", { webContents }, details);
    return webContents;
  }

  function sendRequest(webContents: object, headerName = "User-Agent"): BeforeSendResponse["requestHeaders"] {
    const requestHeaders = { [headerName]: desktopUA, Accept: "text/html" };
    let sentHeaders: BeforeSendResponse["requestHeaders"];
    desktop.onBeforeSendHeaders.mock.calls[0]?.[1]({ webContents, requestHeaders }, (response) => {
      sentHeaders = response.requestHeaders ?? requestHeaders;
    });
    return sentHeaders;
  }

  const chromeUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36";
  expect(sendRequest(openChild("https://idp.example/auth", "mage-oauth-sign-in"))).toEqual({ "User-Agent": chromeUA, Accept: "text/html" });
  expect(sendRequest(openChild("about:blank", "mage-oauth-sign-in"), "user-agent")).toEqual({ "user-agent": chromeUA, Accept: "text/html" });
  for (const frameName of ["mage-oauth", "mage-oauth-1"]) {
    expect(open({ url: "https://idp.example/auth", frameName, features: "", disposition: "new-window", referrer: { url: uiUrl, policy: "default" } })).toEqual({ action: "deny" });
  }
  expect(sendRequest(openChild("about:blank", "mage-file-1"))).toEqual({ "User-Agent": desktopUA, Accept: "text/html" });
  expect(sendRequest(opener)).toEqual({ "User-Agent": desktopUA, Accept: "text/html" });
});

const FINISH = "window.mageSplash.finish().then(revealApp)";

it("loads the app behind the splash, and ends the splash after the app has loaded", async () => {
  const page = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<Stack>();
  const fade = Promise.withResolvers<void>();
  const ui = Promise.withResolvers<void>();
  desktop.loadFile.mockReturnValue(page.promise);
  desktop.start.mockReturnValue({ ready: ready.promise, stop });
  desktop.execute.mockReturnValue(fade.promise);
  desktop.loadURL.mockReturnValue(ui.promise);
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.start).toHaveBeenCalled());
  expect(desktop.loadFile).toHaveBeenCalledWith(expect.stringMatching(/splash\/splash\.html$/), { query: { mode: "splash" } });
  const invocation = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];
  // The slow login shell runs while Electron starts.
  expect(invocation(desktop.probe)).toBeLessThan(invocation(desktop.whenReady));
  expect(invocation(desktop.loadFile)).toBeLessThan(invocation(desktop.start));
  expect(desktop.loadURL).not.toHaveBeenCalled();
  expect(setupItem().enabled).toBe(false);
  ready.resolve(stack);
  // The app does not wait for the splash page.
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  page.resolve();
  await new Promise(setImmediate);
  expect(desktop.execute).not.toHaveBeenCalled();
  ui.resolve();
  await vi.waitFor(() => expect(desktop.execute).toHaveBeenCalledWith(FINISH));
  expect(desktop.removeSplash).not.toHaveBeenCalled();
  expect(setupItem().enabled).toBe(false);
  expect(desktop.background).toHaveBeenLastCalledWith("#000000");
  // The app below the splash has the focus. It must not get the keys.
  const block = desktop.onNavigation.mock.calls.find(([name]) => name === "before-input-event")![1] as unknown as
    (event: { preventDefault(): void }, input: { key: string; meta?: boolean }) => void;
  const preventDefault = vi.fn();
  block({ preventDefault }, { key: "q", meta: true });
  expect(preventDefault).not.toHaveBeenCalled();
  block({ preventDefault }, { key: "Enter" });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(desktop.offNavigation).not.toHaveBeenCalled();
  fade.resolve();
  await vi.waitFor(() => expect(setupItem().enabled).toBe(true));
  expect(desktop.removeSplash).toHaveBeenCalledTimes(1);
  expect(desktop.closeSplash).toHaveBeenCalledTimes(1);
  expect(desktop.offNavigation).toHaveBeenCalledWith("before-input-event", block);
  expect(desktop.background).toHaveBeenLastCalledWith("#0b0b0b");
  setupItem().click?.({} as never, undefined, {} as never);
  expect(desktop.loadURL).toHaveBeenLastCalledWith(`${uiUrl}/setup?restart=1`);
  expect(desktop.execute).toHaveBeenCalledTimes(1);
});

it("does not hold the wait loader until the app has loaded", async () => {
  await fs.mkdir(path.dirname(preferencesFile()), { recursive: true });
  await fs.writeFile(preferencesFile(), '{"splash":false}');
  const ui = Promise.withResolvers<void>();
  desktop.loadURL.mockReturnValue(ui.promise);
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.removeSplash).toHaveBeenCalledTimes(1));
  expect(setupItem().enabled).toBe(false);
  ui.resolve();
  await vi.waitFor(() => expect(setupItem().enabled).toBe(true));
});

it("shows the UI if the fade fails", async () => {
  desktop.execute.mockRejectedValue(new Error());
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.removeSplash).toHaveBeenCalledTimes(1));
  expect(desktop.loadURL.mock.calls).toEqual([[uiUrl]]);
});

it("shows a start error without waiting for the splash page", async () => {
  desktop.loadFile.mockReturnValue(new Promise(() => {}));
  desktop.start.mockImplementation(() => ({ ready: Promise.reject(new Error("Gateway stopped")), stop }));
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalled());
  expect(decodeURIComponent(desktop.loadURL.mock.calls[0][0])).toContain("Gateway stopped");
  await vi.waitFor(() => expect(desktop.removeSplash).toHaveBeenCalledTimes(1));
  expect(desktop.execute).not.toHaveBeenCalled();
  expect(setupItem().enabled).toBe(false);
});

it("keeps the error page if the stack crashes during the fade", async () => {
  const fade = Promise.withResolvers<void>();
  desktop.execute.mockReturnValue(fade.promise);
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.execute).toHaveBeenCalled());
  desktop.start.mock.calls[0][0].onCrash("Gateway stopped");
  fade.reject(new Error());
  await new Promise(setImmediate);
  expect(desktop.loadURL).toHaveBeenCalledTimes(2);
  expect(decodeURIComponent(desktop.loadURL.mock.calls[1][0])).toContain("Gateway stopped");
  expect(desktop.removeSplash).toHaveBeenCalledTimes(1);
  expect(setupItem().enabled).toBe(false);
});

it("ignores the pending splash of the previous start after Restart", async () => {
  const oldFade = Promise.withResolvers<void>();
  const newLoad = Promise.withResolvers<void>();
  desktop.execute.mockReturnValueOnce(oldFade.promise);
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.execute).toHaveBeenCalledTimes(1));
  expect(takeWaitFirstScreen()).toBe(false);
  desktop.loadURL.mockImplementationOnce(() => {
    expect(takeWaitFirstScreen()).toBe(true);
    expect(takeWaitFirstScreen()).toBe(false);
    return newLoad.promise;
  });
  const navigate = desktop.onNavigation.mock.calls.find(([name]) => name === "will-navigate")![1];
  navigate({ preventDefault: vi.fn() }, RESTART_URL);
  // The new start replaces the old splash at once.
  expect(desktop.removeSplash).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledTimes(2));
  expect(desktop.loadFile).toHaveBeenLastCalledWith(expect.any(String), { query: { mode: "wait" } });

  oldFade.resolve();
  await new Promise(setImmediate);
  expect(setupItem().enabled).toBe(false);
  newLoad.resolve();
  await vi.waitFor(() => expect(setupItem().enabled).toBe(true));
  expect(desktop.loadURL.mock.calls).toEqual([[uiUrl], [uiUrl]]);
});

it("does not load the UI if the window closes while the stack starts", async () => {
  const ready = Promise.withResolvers<Stack>();
  desktop.start.mockReturnValue({ ready: ready.promise, stop });
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.start).toHaveBeenCalled());
  for (const [name, listener] of desktop.onWindowEvent.mock.calls) if (name === "closed") listener();
  ready.resolve(stack);
  await new Promise(setImmediate);
  expect(desktop.loadURL).not.toHaveBeenCalled();
  expect(setupItem().enabled).toBe(false);
});

it("does not finish the start from a pending fade during quit", async () => {
  const fade = Promise.withResolvers<void>();
  const shutdown = Promise.withResolvers<void>();
  desktop.execute.mockReturnValue(fade.promise);
  desktop.start.mockReturnValue({ ready: Promise.resolve({ ...stack, stop: () => shutdown.promise }), stop });
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.execute).toHaveBeenCalled());
  const quit = desktop.onAppEvent.mock.calls.find(([name]) => name === "before-quit")![1];
  quit({ preventDefault: vi.fn() });
  fade.resolve();
  await new Promise(setImmediate);
  expect(setupItem().enabled).toBe(false);
  shutdown.resolve();
  await vi.waitFor(() => expect(desktop.exit).toHaveBeenCalledWith(0));
});

it("starts in wait mode from the Restart link after the user corrects invalid JSON", async () => {
  const home = process.env.MAGE_HOME!;
  await fs.mkdir(home);
  const config = path.join(home, "mage.json");
  await fs.writeFile(config, "{");
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalled());
  const [errorUrl] = desktop.loadURL.mock.calls[0];
  expect(decodeURIComponent(errorUrl)).toContain("Mage could not start");
  expect(decodeURIComponent(errorUrl)).toContain("Correct the JSON in the desktop config. Select Restart.");
  expect(decodeURIComponent(errorUrl)).toContain(RESTART_URL);
  expect(desktop.start).not.toHaveBeenCalled();
  expect(desktop.options).toHaveBeenCalledWith(expect.objectContaining({
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 17, y: 17 }, backgroundColor: "#000000",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
      allowRunningInsecureContent: false, experimentalFeatures: false, preload: expect.stringMatching(/theme-preload\.cjs$/) },
  }));

  await fs.writeFile(config, '{"version":3,"agents":[]}');
  const navigate = desktop.onNavigation.mock.calls.find(([name]) => name === "will-navigate")?.[1];
  expect(navigate).toBeDefined();
  navigate?.({ preventDefault: vi.fn() }, RESTART_URL);

  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  expect(desktop.loadFile).toHaveBeenLastCalledWith(expect.any(String), { query: { mode: "wait" } });
  expect(desktop.start).toHaveBeenCalledTimes(1);
  const [menu] = desktop.menu.mock.calls[0];
  expect(menu.map((item) => item.role ?? item.label)).toEqual(["Mage", "editMenu", "viewMenu", "windowMenu"]);
  expect(appMenu().some((item) => item.role === "quit")).toBe(true);
  expect(JSON.parse(await fs.readFile(config, "utf8")).agents).toBe("$MAGE_HOME/agents/*");
});

it("reads the splash checkbox at start and saves its new value for the next start", async () => {
  const userData = path.join(storage.root, "userData");
  await fs.mkdir(userData);
  const preferences = path.join(userData, "desktop-preferences.json");
  await fs.writeFile(preferences, '{"splash":false}');
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  expect(desktop.loadFile).toHaveBeenCalledWith(expect.any(String), { query: { mode: "wait" } });
  const option = appMenu()[appMenu().indexOf(setupItem()) + 1];
  expect(option).toMatchObject({ label: "Show Splash at Start", type: "checkbox", checked: false });
  option.click?.({ checked: true } as never, undefined, {} as never);
  expect(JSON.parse(await fs.readFile(preferences, "utf8"))).toEqual({ splash: true });
  expect(desktop.loadFile).toHaveBeenCalledTimes(1);
});


it.each(["persistent", "fresh"])("sets separate storage paths before Electron is ready in %s mode", async (mode) => {
  storage.packaged = false;
  vi.stubEnv("MAGE_DESKTOP_FRESH", mode === "fresh" ? "1" : undefined);
  vi.stubEnv("MAGE_DESKTOP_DEV_PARENT", storage.root);
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const userData = desktop.setPath.mock.calls.find(([name]) => name === "userData")?.[1];
  expect(userData).toMatch(mode === "fresh" ? /mage-desktop-[^/]+\/userData$/ : /Mage Dev\/[a-f0-9]{64}$/);
  expect(desktop.setPath).toHaveBeenCalledWith("sessionData", userData);
  expect(Math.max(...desktop.setPath.mock.invocationCallOrder)).toBeLessThan(desktop.whenReady.mock.invocationCallOrder[0]);
  const plan = desktop.start.mock.calls[0][0].createPlan({ gatewayPort: 4001, uiPort: 3001, appsPort: 4002 });
  const home = plan.children[0].env.MAGE_HOME!;
  expect(JSON.parse(await fs.readFile(path.join(home, "mage.json"), "utf8")).version).toBe(3);
});

const preferencesFile = () => path.join(storage.root, "userData", "desktop-preferences.json");
const savedBounds = async () => (JSON.parse(await fs.readFile(preferencesFile(), "utf8")) as { windowBounds?: unknown }).windowBounds;

it("opens the window with the saved bounds and falls back to 1280 x 860", async () => {
  await fs.mkdir(path.dirname(preferencesFile()), { recursive: true });
  await fs.writeFile(preferencesFile(), JSON.stringify({ windowBounds: { x: 300, y: 200, width: 900, height: 600 } }));
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.options).toHaveBeenCalled());
  expect(desktop.options).toHaveBeenCalledWith(expect.objectContaining({ x: 300, y: 200, width: 900, height: 600 }));

  vi.resetModules();
  desktop.options.mockClear();
  await fs.rm(preferencesFile());
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.options).toHaveBeenCalled());
  const options = desktop.options.mock.calls[0][0] as BrowserWindowConstructorOptions;
  expect(options).toMatchObject({ width: 1280, height: 860 });
  expect(options.x).toBeUndefined();
});

it("saves the window bounds before the stack stops when quitting", async () => {
  const shutdown = Promise.withResolvers<void>();
  desktop.start.mockReturnValue({ ready: Promise.resolve({ ...stack, stop: () => shutdown.promise }), stop });
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const quit = desktop.onAppEvent.mock.calls.find(([name]) => name === "before-quit")![1];
  quit({ preventDefault: vi.fn() });
  expect(await savedBounds()).toEqual({ x: 120, y: 80, width: 1000, height: 700 });
  expect(desktop.exit).not.toHaveBeenCalled();
  shutdown.resolve();
  await vi.waitFor(() => expect(desktop.exit).toHaveBeenCalledWith(0));
});

it("saves the window bounds when the main window closes", async () => {
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  desktop.normalBounds.mockReturnValue({ x: 5, y: 6, width: 700, height: 500 });
  desktop.onWindowEvent.mock.calls.find(([name]) => name === "close")![1]();
  expect(await savedBounds()).toEqual({ x: 5, y: 6, width: 700, height: 500 });
});

it("loads the saved return path instead of the root URL on startup", async () => {
  const userData = path.join(storage.root, "userData");
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(path.join(userData, "desktop-update.json"), JSON.stringify({ returnPath: "/chat/pif?thread=t1#m2" }));
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(`${uiUrl}/chat/pif?thread=t1#m2`));
});

it("stops the stack before quitAndInstall and does not block restart when the page never answers", async () => {
  const order: string[] = [];
  const stopStack = vi.fn(async () => { order.push("stop"); });
  desktop.relaunch.mockImplementationOnce(() => { order.push("relaunch"); });
  desktop.quit.mockImplementationOnce(() => { order.push("quit"); });
  mockUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: "0.31.2" } });
  const updaterHandlers = new Map<string, (...args: unknown[]) => void>();
  mockUpdater.on.mockImplementation((event: string, listener: (...args: unknown[]) => void) => {
    updaterHandlers.set(event, listener);
  });
  mockUpdater.downloadUpdate.mockImplementationOnce(async () => {
    updaterHandlers.get("update-downloaded")?.({ version: "0.31.2" });
  });
  desktop.start.mockReturnValue({ ready: Promise.resolve({ ...stack, stop: stopStack }), stop: stopStack });
  storage.packaged = false;
  vi.stubEnv("MAGE_DESKTOP_UPDATE_FEED", "http://127.0.0.1:4567");
  vi.stubEnv("MAGE_DESKTOP_FRESH", "1");
  vi.stubEnv("MAGE_DESKTOP_DEV_PARENT", storage.root);

  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const handle = desktop.ipcHandle.mock.calls.find(([name]) => name === "desktop-update")![1];
  await vi.waitFor(async () => {
    expect(await handle({ senderFrame: uiFrame }, "state")).toMatchObject({ phase: "available", version: "0.31.2" });
  });
  await handle({ senderFrame: uiFrame }, "update");
  await vi.waitFor(() => expect(desktop.relaunch).toHaveBeenCalledTimes(1), { timeout: 4000 });
  expect(order).toEqual(["stop", "relaunch", "quit"]);
  expect(desktop.exit).not.toHaveBeenCalled();

  const beforeQuit = desktop.onAppEvent.mock.calls.find(([name]) => name === "before-quit")![1];
  const preventDefault = vi.fn();
  beforeQuit({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
});

it("ends a normal quit with app.quit when an update is downloaded and waiting", async () => {
  const stopStack = vi.fn(async () => {});
  mockUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: "0.31.2" } });
  const updaterHandlers = new Map<string, (...args: unknown[]) => void>();
  mockUpdater.on.mockImplementation((event: string, listener: (...args: unknown[]) => void) => {
    updaterHandlers.set(event, listener);
  });
  mockUpdater.downloadUpdate.mockImplementationOnce(async () => {
    updaterHandlers.get("update-downloaded")?.({ version: "0.31.2" });
  });
  desktop.start.mockReturnValue({ ready: Promise.resolve({ ...stack, stop: stopStack }), stop: stopStack });
  storage.packaged = false;
  vi.stubEnv("MAGE_DESKTOP_UPDATE_FEED", "http://127.0.0.1:4567");
  vi.stubEnv("MAGE_DESKTOP_FRESH", "1");
  vi.stubEnv("MAGE_DESKTOP_DEV_PARENT", storage.root);

  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const home = desktop.start.mock.calls[0][0].createPlan({ gatewayPort: 4001, uiPort: 3001, appsPort: 4002 }).children[0].env.MAGE_HOME!;
  await fs.mkdir(path.join(home, "run"), { recursive: true });
  await fs.writeFile(path.join(home, "run", "active-turns.json"), JSON.stringify({
    pid: process.pid,
    updatedAt: "2026-12-22T00:00:00.000Z",
    turns: [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }],
  }));

  const handle = desktop.ipcHandle.mock.calls.find(([name]) => name === "desktop-update")![1];
  await vi.waitFor(async () => {
    expect(await handle({ senderFrame: uiFrame }, "state")).toMatchObject({ phase: "available", version: "0.31.2" });
  });
  await handle({ senderFrame: uiFrame }, "update");
  await vi.waitFor(async () => {
    expect(await handle({ senderFrame: uiFrame }, "state")).toMatchObject({ phase: "waiting", version: "0.31.2" });
  });

  const beforeQuit = desktop.onAppEvent.mock.calls.find(([name]) => name === "before-quit")![1];
  beforeQuit({ preventDefault: vi.fn() });
  await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledTimes(1));
  expect(stopStack).toHaveBeenCalledTimes(1);
  expect(desktop.exit).not.toHaveBeenCalled();
});

it("marks arrival played via desktop-update IPC only from the current frame", async () => {
  mockUpdater.checkForUpdates.mockResolvedValue({ updateInfo: { version: "0.31.2" } });
  storage.packaged = false;
  vi.stubEnv("MAGE_DESKTOP_UPDATE_FEED", "http://127.0.0.1:4567");
  vi.stubEnv("MAGE_DESKTOP_FRESH", "1");
  vi.stubEnv("MAGE_DESKTOP_DEV_PARENT", storage.root);

  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const handle = desktop.ipcHandle.mock.calls.find(([name]) => name === "desktop-update")![1];
  await vi.waitFor(async () => {
    expect(await handle({ senderFrame: uiFrame }, "state")).toMatchObject({
      phase: "available",
      version: "0.31.2",
      arrivalPending: true,
    });
  });

  // Wrong frame is rejected and leaves arrivalPending on.
  expect(await handle({ senderFrame: { url: "https://evil.example", origin: "https://evil.example", detached: false } }, "arrival-played")).toBeNull();
  expect(await handle({ senderFrame: uiFrame }, "state")).toMatchObject({ arrivalPending: true });

  // Current frame turns arrivalPending off using the shell's own version.
  expect(await handle({ senderFrame: uiFrame }, "arrival-played")).toMatchObject({
    version: "0.31.2",
    arrivalPending: false,
  });
});

it("gives each new web contents a right-click menu", async () => {
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
  await import("./main.js");
  const contentsCreated = desktop.onAppEvent.mock.calls.find(([name]) => name === "web-contents-created")![1];
  contentsCreated({ preventDefault: vi.fn() }, contents);
  contents.emit("context-menu", {}, { isEditable: false, selectionText: "blue heron", editFlags: { canCopy: true } });
  expect(desktop.popup.mock.calls).toEqual([[[expect.objectContaining({ label: "Copy" })]]]);
});

// ALG-1167: the main process seam, from the Testing Decisions of ALG-1167 (approved by Pom on the issue).
it("closes only the sign-in window and reloads its opener when it goes to the UI origin", async () => {
  const opener = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn<WebContents["setWindowOpenHandler"]>(), reload: vi.fn() });
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.loadURL).toHaveBeenCalledWith(uiUrl));
  const contentsCreated = desktop.onAppEvent.mock.calls.find(([name]) => name === "web-contents-created")![1];
  contentsCreated({ preventDefault: vi.fn() }, opener);

  function openChild(frameName: string) {
    const child = { webContents: new EventEmitter(), close: vi.fn() };
    opener.emit("did-create-window", child, { frameName });
    return child;
  }
  const redirect = (child: ReturnType<typeof openChild>, url: string, isMainFrame = true) =>
    child.webContents.emit("will-redirect", { preventDefault: vi.fn(), url, isMainFrame });

  const signIn = openChild("mage-oauth-sign-in");
  redirect(signIn, "http://127.0.0.1:4000/api/auth/error?error=unable_to_create_user");
  redirect(signIn, "https://accounts.google.test/consent");
  redirect(signIn, `${uiUrl}/`, false);
  expect(signIn.close).not.toHaveBeenCalled();
  expect(opener.reload).not.toHaveBeenCalled();
  redirect(signIn, `${uiUrl}/`);
  expect(signIn.close).toHaveBeenCalledTimes(1);
  expect(opener.reload).toHaveBeenCalledTimes(1);

  const connect = openChild("mage-oauth-1");
  redirect(connect, `${uiUrl}/`);
  expect(connect.close).not.toHaveBeenCalled();
  expect(opener.reload).toHaveBeenCalledTimes(1);
});

it("gives the stack the fixed port of the home, and reads it again on each start", async () => {
  const home = process.env.MAGE_HOME!;
  await fs.mkdir(home);
  storage.packaged = false;
  await import("./main.js");
  await vi.waitFor(() => expect(desktop.start).toHaveBeenCalled());
  const { fixedGatewayPort, fixedUiPort } = desktop.start.mock.calls[0][0];
  expect(fixedGatewayPort!()).toBeUndefined();
  await fs.writeFile(path.join(home, "mage.json"), JSON.stringify({
    gateway: { port: 4009 },
    extensions: { multiUser: { enabled: true, oauth: { google: { clientId: "a", clientSecret: "b" } } } },
  }));
  expect(fixedGatewayPort!()).toBe(4009);
  expect(fixedUiPort!()).toBeUndefined();
  await fs.writeFile(path.join(home, "mage.json"), JSON.stringify({ remoteAccess: { hostName: "desk.example.ts.net", uiPort: 3007 } }));
  expect(fixedUiPort!()).toBe(3007);
});
