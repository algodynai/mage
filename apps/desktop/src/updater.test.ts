import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDesktopUpdater,
  createElectronUpdateDriver,
  createLazyUpdateDriver,
  isSafeReturnPath,
  readActiveTurnsFile,
  type ActiveWorkEntry,
  type UpdateDriver,
  type UpdateDriverEvents,
  type UpdateState,
} from "./updater.js";

const jsAutoUpdater = Object.assign(new EventEmitter(), {
  checkForUpdates: vi.fn(async () => ({ updateInfo: { version: "0.31.2" } })),
  downloadUpdate: vi.fn(async () => {}),
  quitAndInstall: vi.fn(),
});
vi.mock("electron-updater", () => ({
  autoUpdater: jsAutoUpdater,
  CancellationToken: class { cancel() {} },
}));

function createFakeDriver() {
  let handlers: UpdateDriverEvents = {};
  const check = vi.fn<() => Promise<{ version: string } | null>>(async () => null);
  const download = vi.fn<() => Promise<void>>(async () => {});
  const cancel = vi.fn();
  const quitAndInstall = vi.fn<() => void>();
  const driver: UpdateDriver = {
    on(next) {
      handlers = { ...handlers, ...next };
    },
    checkForUpdates: check,
    downloadUpdate: download,
    cancelDownload: cancel,
    quitAndInstall,
  };
  return { driver, handlers: () => handlers, check, download, cancel, quitAndInstall };
}

describe("isSafeReturnPath", () => {
  it("accepts only origin-relative paths with optional query and hash", () => {
    expect(isSafeReturnPath("/chat/pif?thread=t1#m2")).toBe(true);
    expect(isSafeReturnPath("/")).toBe(true);
    expect(isSafeReturnPath("//evil.example/path")).toBe(false);
    expect(isSafeReturnPath("https://evil.example/chat")).toBe(false);
    expect(isSafeReturnPath("javascript:alert(1)")).toBe(false);
    expect(isSafeReturnPath("chat/pif")).toBe(false);
    expect(isSafeReturnPath("/chat\\evil")).toBe(false);
    expect(isSafeReturnPath("/chat\npif")).toBe(false);
    expect(isSafeReturnPath("")).toBe(false);
  });
});

describe("readActiveTurnsFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mage-active-turns-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns entries when PID is alive and empty when missing, corrupt, or dead", () => {
    expect(readActiveTurnsFile(dir)).toEqual([]);
    const file = path.join(dir, "run", "active-turns.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{bad json");
    expect(readActiveTurnsFile(dir)).toEqual([]);

    fs.writeFileSync(file, JSON.stringify({
      pid: process.pid,
      updatedAt: "2026-12-22T00:00:00.000Z",
      turns: [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }],
    }));
    expect(readActiveTurnsFile(dir)).toEqual([
      { kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" },
    ]);

    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    expect(readActiveTurnsFile(dir)).toEqual([]);
  });
});

describe("createDesktopUpdater", () => {
  let userData: string;

  beforeEach(() => {
    vi.useFakeTimers();
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "mage-updater-"));
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  function makeUpdater(overrides: Partial<Parameters<typeof createDesktopUpdater>[0]> = {}) {
    const fake = createFakeDriver();
    const activeWork = { items: [] as ActiveWorkEntry[] };
    const log = vi.fn();
    const stopStack = vi.fn(async () => {});
    const restartStack = vi.fn(async () => {});
    const saveBounds = vi.fn();
    const moveToApplications = vi.fn(async () => true);
    const capturePageState = vi.fn(async () => ({
      path: "/chat/pif?thread=t1",
      drafts: { "pif::": "unsent draft" },
    }));
    const openExternal = vi.fn();
    const states: UpdateState[] = [];

    const updater = createDesktopUpdater({
      currentVersion: "0.31.1",
      userData,
      enabled: true,
      localFeed: false,
      inApplications: true,
      driver: fake.driver,
      readActiveWork: () => activeWork.items,
      stopStack,
      restartStack,
      saveBounds,
      moveToApplications,
      capturePageState,
      openExternal,
      log,
      checkIntervalMs: 4 * 60 * 60 * 1000,
      waitPollMs: 1000,
      captureTimeoutMs: 2000,
      ...overrides,
    });
    updater.subscribe((state) => {
      if (state) states.push(state);
    });
    return { updater, fake, activeWork, log, stopStack, restartStack, saveBounds, moveToApplications, capturePageState, openExternal, states };
  }

  it("reports disabled when not enabled and ignores commands", async () => {
    const { updater, fake } = makeUpdater({ enabled: false });
    expect(updater.getState()).toBeNull();
    await updater.check();
    expect(fake.check).not.toHaveBeenCalled();
  });

  it("checks silently on start, opens card for newer version, and keeps Later across relaunch", async () => {
    const first = makeUpdater();
    first.fake.check.mockRejectedValueOnce(new Error("offline"));
    await first.updater.start();
    expect(first.log).toHaveBeenCalledTimes(1);
    expect(first.updater.getState()).toMatchObject({ current: "0.31.1", phase: "idle", card: false });

    // Menu check shows error.
    first.fake.check.mockRejectedValueOnce(new Error("offline"));
    await first.updater.check();
    expect(first.updater.getState()).toMatchObject({ current: "0.31.1", phase: "checkFailed", card: false });

    // Menu check finds 0.31.2 -> opens card.
    first.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await first.updater.check();
    expect(first.updater.getState()).toMatchObject({ current: "0.31.1", version: "0.31.2", phase: "available", card: true });

    // Later hides card and persists version.
    first.updater.later();
    expect(first.updater.getState()).toMatchObject({ version: "0.31.2", phase: "available", card: false });
    first.updater.stop();

    // Relaunch: auto check finds 0.31.2 -> stays closed.
    const second = makeUpdater();
    second.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await second.updater.start();
    expect(second.updater.getState()).toMatchObject({ version: "0.31.2", phase: "available", card: false });

    // Menu check re-opens card even after Later.
    second.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await second.updater.check();
    expect(second.updater.getState()).toMatchObject({ version: "0.31.2", phase: "available", card: true });

    // Auto check for a newer version 0.31.3 opens card again.
    second.updater.later();
    second.fake.check.mockResolvedValueOnce({ version: "0.31.3" });
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
    expect(second.updater.getState()).toMatchObject({ version: "0.31.3", phase: "available", card: true });
    second.updater.stop();
  });

  it("shows upToDate on manual check when no newer version exists", async () => {
    const { updater, fake } = makeUpdater();
    fake.check.mockResolvedValueOnce({ version: "0.31.1" });
    await updater.check();
    expect(updater.getState()).toMatchObject({ current: "0.31.1", phase: "upToDate", card: false });
  });

  it("shows notInApplications when update exists outside Applications", async () => {
    const { updater, fake } = makeUpdater({ inApplications: false });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    expect(updater.getState()).toMatchObject({ version: "0.31.2", phase: "notInApplications", card: true });
  });

  it("keeps download progress and Cancel when a background check finishes late", async () => {
    const { updater, fake } = makeUpdater({ checkIntervalMs: 1000 });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.start();

    let finishCheck!: (result: { version: string }) => void;
    fake.check.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);

    let rejectDownload!: (error: Error) => void;
    fake.download.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectDownload = reject; }));
    const download = updater.update();
    fake.handlers().progress?.({ transferred: 50, total: 100 });
    finishCheck({ version: "0.31.3" });
    await vi.advanceTimersByTimeAsync(0);

    expect(updater.getState()).toMatchObject({
      phase: "downloading", version: "0.31.2", card: true, progress: { done: 50, total: 100 },
    });
    updater.cancel();
    expect(fake.cancel).toHaveBeenCalledOnce();
    rejectDownload(new Error("cancelled"));
    await download;
    expect(updater.getState()).toMatchObject({ phase: "available", version: "0.31.2", card: false });
    updater.stop();
  });

  it("downloads with progress, supports cancel, verifies signature in packaged mode, and restarts", async () => {
    const { updater, fake, stopStack, saveBounds, capturePageState } = makeUpdater();
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();

    let rejectDownload: ((err: Error) => void) | undefined;
    fake.download.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectDownload = reject; }));
    const cancelRun = updater.update();
    fake.handlers().progress?.({ transferred: 97_000_000, total: 231_000_000 });
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      version: "0.31.2",
      card: true,
      progress: { done: 97_000_000, total: 231_000_000 },
    });

    updater.cancel();
    expect(fake.cancel).toHaveBeenCalledTimes(1);
    rejectDownload?.(new Error("cancelled"));
    await cancelRun;
    expect(updater.getState()).toMatchObject({ phase: "available", version: "0.31.2", card: false });

    // Start again and finish full verify -> restart.
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "verifying", version: "0.31.2", card: true });
    expect(fake.quitAndInstall).not.toHaveBeenCalled();

    fake.handlers().nativeDownloaded?.({ version: "0.31.2" });
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
    expect(capturePageState).toHaveBeenCalledTimes(1);
    expect(saveBounds).toHaveBeenCalledTimes(1);
    expect(stopStack).toHaveBeenCalledTimes(1);
    expect(updater.shouldNormalQuit()).toBe(true);

    // Drafts file saved with mode 0600 and deleted when consumed.
    const draftsPath = path.join(userData, "desktop-update-drafts.json");
    expect(fs.statSync(draftsPath).mode & 0o777).toBe(0o600);
    expect(updater.takeReturnPath()).toBe("/chat/pif?thread=t1");
    expect(updater.takeReturnPath()).toBeNull();
    expect(fs.existsSync(draftsPath)).toBe(true);
    expect(updater.takeDrafts()).toEqual({ "pif::": "unsent draft" });
    expect(fs.existsSync(draftsPath)).toBe(false);
    expect(updater.takeDrafts()).toEqual({});
  });

  it("skips macOS signature wait in localFeed mode", async () => {
    const { updater, fake } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
  });

  describe("packaged Electron driver", () => {
    afterEach(() => {
      jsAutoUpdater.removeAllListeners();
      jsAutoUpdater.downloadUpdate.mockClear();
      jsAutoUpdater.quitAndInstall.mockClear();
    });

    it("keeps an active download when the background check emits an error", async () => {
      const driver = await createElectronUpdateDriver({
        nativeAutoUpdater: new EventEmitter(), relaunchAndQuit: vi.fn(),
      });
      const { updater } = makeUpdater({ driver, checkIntervalMs: 1000 });
      await updater.start();
      let rejectCheck!: (error: Error) => void;
      jsAutoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectCheck = (error) => {
          jsAutoUpdater.emit("error", error, "Cannot check for updates: offline");
          reject(error);
        };
      }));
      await vi.advanceTimersByTimeAsync(1000);
      await updater.update();
      rejectCheck(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);

      expect(updater.getState()).toMatchObject({ phase: "downloading", version: "0.31.2" });
      updater.stop();
    });

    async function download() {
      const nativeAutoUpdater = new EventEmitter();
      const relaunchAndQuit = vi.fn();
      const driver = await createElectronUpdateDriver({ nativeAutoUpdater, relaunchAndQuit });
      const { updater, activeWork, stopStack } = makeUpdater({ driver });
      await updater.check();
      await updater.update();
      expect(jsAutoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
      jsAutoUpdater.emit("update-downloaded", { version: "0.31.2" });
      expect(updater.getState()).toMatchObject({ phase: "verifying", version: "0.31.2" });
      expect(jsAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
      return { updater, activeWork, stopStack, nativeAutoUpdater, relaunchAndQuit };
    }

    it("waits for native verification and active work before installing", async () => {
      const { updater, activeWork, stopStack, nativeAutoUpdater, relaunchAndQuit } = await download();
      activeWork.items = [{ kind: "turn", agentId: "sample", startedAt: "2026-01-01T00:00:00.000Z" }];
      nativeAutoUpdater.emit("update-downloaded");
      await vi.advanceTimersByTimeAsync(1000);
      expect(updater.getState()).toMatchObject({
        phase: "waiting", version: "0.31.2", waitingFor: { agentIds: ["sample"], losesReply: true },
      });
      expect(stopStack).not.toHaveBeenCalled();
      expect(jsAutoUpdater.quitAndInstall).not.toHaveBeenCalled();

      activeWork.items = [];
      await vi.advanceTimersByTimeAsync(1000);
      expect(updater.getState()).toMatchObject({ phase: "ready", version: "0.31.2" });
      expect(stopStack).toHaveBeenCalledTimes(1);
      expect(jsAutoUpdater.quitAndInstall.mock.calls).toEqual([[false, true]]);
      expect(relaunchAndQuit).not.toHaveBeenCalled();
    });

    it("reports native verification errors as a damaged update", async () => {
      const { updater, stopStack, nativeAutoUpdater } = await download();
      nativeAutoUpdater.emit("error", new Error("native verification failed"));
      expect(updater.getState()).toMatchObject({ phase: "damaged", version: "0.31.2", card: true });
      expect(stopStack).not.toHaveBeenCalled();
      expect(jsAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["{bad json", {}],
    ['["draft"]', {}],
    ["null", {}],
    ['{"sample::":" draft ","spaces::":"  ","empty":"","number":7,"nested":{}}', { "sample::": " draft ", "spaces::": "  " }],
  ] as const)("consumes saved drafts with disk contents %s", (raw, expected) => {
    const { updater } = makeUpdater();
    const file = path.join(userData, "desktop-update-drafts.json");
    fs.writeFileSync(file, raw);
    expect(updater.takeDrafts()).toEqual(expected);
    expect(fs.existsSync(file)).toBe(false);
  });

  it.each([
    [{ "sample::": " draft ", "spaces::": "  ", empty: "", number: 7 }, { "sample::": " draft ", "spaces::": "  " }],
    [["draft"], null],
    [{ empty: "", nested: {} }, null],
  ] as const)("persists only nonempty string drafts from capture %j", async (drafts, expected) => {
    const { updater, fake } = makeUpdater({
      localFeed: true,
      capturePageState: async () => ({ path: "/chat", drafts }),
    });
    const file = path.join(userData, "desktop-update-drafts.json");
    fs.writeFileSync(file, '{"stale":"draft"}');
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
    if (expected) {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } else {
      expect(fs.existsSync(file)).toBe(false);
    }
    expect(updater.takeDrafts()).toEqual(expected ?? {});
  });

  it("distinguishes downloadFailed from damaged and retries cleanly", async () => {
    const { updater, fake } = makeUpdater();
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();

    fake.download.mockRejectedValueOnce(new Error("net::ERR_INTERNET_DISCONNECTED"));
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "downloadFailed", version: "0.31.2", card: true });

    fake.download.mockRejectedValueOnce(new Error("net::ERR_CONTENT_LENGTH_MISMATCH"));
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "downloadFailed", version: "0.31.2", card: true });

    fake.download.mockRejectedValueOnce(new Error("sha512 checksum mismatch"));
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "damaged", version: "0.31.2", card: true });

    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "verifying", version: "0.31.2", card: true });
    fake.handlers().error?.(new Error("code signature did not pass validation"));
    expect(updater.getState()).toMatchObject({ phase: "damaged", version: "0.31.2", card: true });
  });

  it("waits for active work, reports losesReply accurately, handles extensionInstall-only, and restarts when idle or forced", async () => {
    const { updater, fake, activeWork } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();

    // Extension install only -> verifying phase (no buttons).
    activeWork.items = [{ kind: "extensionInstall", id: "ext-1", startedAt: "2026-12-22T00:00:00.000Z" }];
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    expect(updater.getState()).toMatchObject({ phase: "verifying", version: "0.31.2", card: true });
    expect(fake.quitAndInstall).not.toHaveBeenCalled();

    // Durable agent only -> waiting with losesReply: false.
    activeWork.items = [
      { kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" },
      { kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:01.000Z" },
    ];
    await vi.advanceTimersByTimeAsync(1000);
    expect(updater.getState()).toMatchObject({
      phase: "waiting",
      version: "0.31.2",
      card: true,
      waitingFor: { agentIds: ["pif"], losesReply: false },
    });

    // Add non-durable run -> losesReply: true, distinct agentIds.
    activeWork.items.push({ kind: "turn", agentId: "lode", startedAt: "2026-12-22T00:00:02.000Z" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(updater.getState()).toMatchObject({
      phase: "waiting",
      waitingFor: { agentIds: ["pif", "lode"], losesReply: true },
    });

    // Work finishes -> restarts automatically.
    activeWork.items = [];
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
  });

  it("supports restartNow and recovers with installFailed when quitAndInstall throws", async () => {
    const { updater, fake, activeWork, restartStack } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    expect(updater.getState()?.phase).toBe("waiting");

    fake.quitAndInstall.mockImplementationOnce(() => {
      throw new Error("install boom");
    });
    await updater.restartNow();
    expect(restartStack).toHaveBeenCalledTimes(1);
    expect(updater.getState()).toMatchObject({ phase: "installFailed", version: "0.31.2", card: true });
    expect(updater.shouldNormalQuit()).toBe(true);
  });

  it("restarts the stack and shows installFailed when quitAndInstall emits an error event", async () => {
    const { updater, fake, activeWork, restartStack } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    expect(updater.getState()?.phase).toBe("waiting");

    await updater.restartNow();
    expect(fake.quitAndInstall).toHaveBeenCalledTimes(1);

    fake.handlers().error?.(new Error("native installer failed"));
    await vi.waitFor(() => expect(updater.getState()?.phase).toBe("installFailed"));
    expect(restartStack).toHaveBeenCalledTimes(1);
    expect(updater.getState()).toMatchObject({ phase: "installFailed", version: "0.31.2", card: true });
    expect(updater.isAllowingNormalQuit()).toBe(false);
  });

  it("reports updated when the saved target version runs, or installFailed when the old version still runs", async () => {
    const first = makeUpdater({ localFeed: true });
    first.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await first.updater.check();
    first.fake.download.mockImplementationOnce(async () => {
      first.fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await first.updater.update();
    await vi.waitFor(() => expect(first.fake.quitAndInstall).toHaveBeenCalledTimes(1));
    first.updater.stop();

    // Next start on 0.31.2 -> updated once.
    const upgraded = makeUpdater({ currentVersion: "0.31.2" });
    await upgraded.updater.start();
    expect(upgraded.updater.getState()).toMatchObject({ current: "0.31.2", version: "0.31.2", phase: "updated", card: true });
    upgraded.updater.close();
    expect(upgraded.updater.getState()).toMatchObject({ current: "0.31.2", phase: "idle", card: false });
    upgraded.updater.stop();

    // Simulate quit with downloaded update still running old version.
    const second = makeUpdater({ localFeed: true });
    second.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await second.updater.check();
    second.fake.download.mockImplementationOnce(async () => {
      second.fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await second.updater.update();
    await vi.waitFor(() => expect(second.fake.quitAndInstall).toHaveBeenCalledTimes(1));
    second.updater.stop();

    const rolledBack = makeUpdater({ currentVersion: "0.31.1" });
    await rolledBack.updater.start();
    expect(rolledBack.updater.getState()).toMatchObject({ current: "0.31.1", version: "0.31.2", phase: "installFailed", card: true });
    rolledBack.updater.stop();
  });

  it("keeps installFailed visible after start check when the feed still offers the failed version", async () => {
    const first = makeUpdater({ localFeed: true });
    first.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await first.updater.check();
    first.fake.download.mockImplementationOnce(async () => {
      first.fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await first.updater.update();
    await vi.waitFor(() => expect(first.fake.quitAndInstall).toHaveBeenCalledTimes(1));
    first.updater.stop();

    const relaunched = makeUpdater({ currentVersion: "0.31.1" });
    relaunched.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await relaunched.updater.start();
    expect(relaunched.updater.getState()).toMatchObject({
      current: "0.31.1",
      version: "0.31.2",
      phase: "installFailed",
      card: true,
    });
    relaunched.updater.stop();
  });

  it("does not block restart when capturePageState hangs past the 2s timeout", async () => {
    const { updater, fake } = makeUpdater({
      localFeed: true,
      capturePageState: () => new Promise(() => {}),
    });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
  });

  it("does not auto-restart after Later while waiting, and opens waiting card when openCard is called", async () => {
    const { updater, fake, activeWork } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    fake.download.mockImplementationOnce(async () => {
      fake.handlers().downloaded?.({ version: "0.31.2" });
    });
    await updater.update();
    updater.later();
    expect(updater.getState()).toMatchObject({ phase: "waiting", card: false });

    activeWork.items = [];
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.getState()).toMatchObject({ phase: "ready", card: false });

    // Reopen from gear menu -> restarts immediately now that idle.
    updater.openCard();
    await vi.waitFor(() => expect(fake.quitAndInstall).toHaveBeenCalledTimes(1));
  });

  it("ignores a stale rejection from a cancelled download after retry starts", async () => {
    const { updater, fake } = makeUpdater({ localFeed: true });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();

    let rejectFirst: ((err: Error) => void) | undefined;
    let resolveSecond: (() => void) | undefined;
    fake.download
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const first = updater.update();
    updater.cancel();
    const second = updater.update();
    rejectFirst?.(new Error("stale failure"));
    await first;
    expect(updater.getState()).toMatchObject({ phase: "downloading", version: "0.31.2", card: true });

    resolveSecond?.();
    await second;
  });

  it("waits for active work before moveToApplications and recovers if the move returns false", async () => {
    const { updater, fake, activeWork, moveToApplications, restartStack } = makeUpdater({ inApplications: false });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    await updater.moveToApplications();
    expect(moveToApplications).not.toHaveBeenCalled();
    expect(updater.getState()).toMatchObject({ phase: "waiting", version: "0.31.2", card: true });

    moveToApplications.mockResolvedValueOnce(false);
    activeWork.items = [];
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(moveToApplications).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(restartStack).toHaveBeenCalledTimes(1));
    expect(updater.getState()).toMatchObject({ phase: "notInApplications", version: "0.31.2", card: true });
  });

  it("moves immediately when restartNow is called while moveToApplications is waiting", async () => {
    const { updater, fake, activeWork, moveToApplications } = makeUpdater({ inApplications: false });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    await updater.moveToApplications();
    expect(moveToApplications).not.toHaveBeenCalled();
    expect(updater.getState()).toMatchObject({ phase: "waiting", version: "0.31.2", card: true });

    await updater.restartNow();
    expect(moveToApplications).toHaveBeenCalledTimes(1);
  });

  it("cancels a waiting move when later is called so going idle does not move the app", async () => {
    const { updater, fake, activeWork, moveToApplications } = makeUpdater({ inApplications: false });
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    activeWork.items = [{ kind: "durable", agentId: "pif", resumable: true, startedAt: "2026-12-22T00:00:00.000Z" }];
    await updater.moveToApplications();
    expect(updater.getState()).toMatchObject({ phase: "waiting", version: "0.31.2", card: true });

    updater.later();
    expect(updater.getState()).toMatchObject({ phase: "notInApplications", version: "0.31.2", card: false });

    activeWork.items = [];
    await vi.advanceTimersByTimeAsync(2000);
    expect(moveToApplications).not.toHaveBeenCalled();

    // Restart now does nothing after Later cancelled the waiting move.
    await updater.restartNow();
    expect(moveToApplications).not.toHaveBeenCalled();

    // Reopening the card shows Move Mage to Applications again.
    updater.openCard();
    expect(updater.getState()).toMatchObject({ phase: "notInApplications", version: "0.31.2", card: true });
  });

  it("opens only the GitHub release notes URL for the known version", async () => {
    const { updater, fake, openExternal } = makeUpdater();
    fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await updater.check();
    updater.openReleaseNotes();
    expect(openExternal).toHaveBeenCalledWith("https://github.com/algodynai/mage/releases/tag/v0.31.2");
  });

  it("tracks arrivalPending per version across restarts and only for available or notInApplications", async () => {
    const first = makeUpdater({ inApplications: false });
    first.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await first.updater.start();
    expect(first.updater.getState()).toMatchObject({
      version: "0.31.2",
      phase: "notInApplications",
      card: true,
      arrivalPending: true,
    });

    first.updater.markArrivalPlayed();
    expect(first.updater.getState()).toMatchObject({
      version: "0.31.2",
      phase: "notInApplications",
      card: true,
      arrivalPending: false,
    });
    first.updater.stop();

    // Restart with the same version -> arrival stays played.
    const second = makeUpdater({ inApplications: true });
    second.fake.check.mockResolvedValueOnce({ version: "0.31.2" });
    await second.updater.start();
    expect(second.updater.getState()).toMatchObject({
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: false,
    });

    // Newer version -> arrivalPending turns back on.
    second.fake.check.mockResolvedValueOnce({ version: "0.31.3" });
    await second.updater.check();
    expect(second.updater.getState()).toMatchObject({
      version: "0.31.3",
      phase: "available",
      card: true,
      arrivalPending: true,
    });

    // Other phases (e.g. downloading) never carry arrivalPending.
    second.fake.download.mockImplementationOnce(() => new Promise(() => {}));
    void second.updater.update();
    expect(second.updater.getState()).toMatchObject({
      version: "0.31.3",
      phase: "downloading",
      arrivalPending: false,
    });
    second.updater.stop();
  });
});

describe("createLazyUpdateDriver", () => {
  it("loads the driver at the first check, passes the handlers on, and tries again after a failed load", async () => {
    const fake = createFakeDriver();
    fake.check.mockResolvedValue({ version: "2.0.0" });
    const load = vi.fn<() => Promise<UpdateDriver>>(async () => fake.driver);
    load.mockRejectedValueOnce(new Error("No module"));
    const driver = createLazyUpdateDriver(load);
    const progress = vi.fn();
    driver.on({ progress });
    expect(load).not.toHaveBeenCalled();
    driver.cancelDownload();
    expect(() => driver.quitAndInstall()).toThrow();

    await expect(driver.checkForUpdates()).rejects.toThrow("No module");
    await expect(driver.checkForUpdates()).resolves.toEqual({ version: "2.0.0" });
    await driver.downloadUpdate();
    expect(load).toHaveBeenCalledTimes(2);
    fake.handlers().progress?.({ transferred: 1, total: 2 });
    expect(progress).toHaveBeenCalledTimes(1);
    driver.quitAndInstall();
    expect(fake.quitAndInstall).toHaveBeenCalledTimes(1);
  });
});
