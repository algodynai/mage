import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktopUpdateBridge } from "./desktop-update.js";
import { createDesktopUpdater } from "./updater.js";

let userData: string;
beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-update-bridge-"));
});
afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

function attach() {
  const origin = "https://desktop.example";
  const frame = { url: `${origin}/chat`, origin, detached: false };
  const handle = vi.fn<(channel: string, handler: (event: { senderFrame: typeof frame }, action: unknown) => Promise<unknown>) => void>();
  const ipc = Object.assign(new EventEmitter(), { handle });
  const send = vi.fn<(channel: string, value: unknown) => void>();
  const isDestroyed = () => false;
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, getURL: () => frame.url, ipc, send, isDestroyed });
  const win = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed });
  const bridge = createDesktopUpdateBridge();
  const openExternal = vi.fn();
  const updater = createDesktopUpdater({
    currentVersion: "1.0.0",
    userData,
    enabled: true,
    localFeed: false,
    inApplications: true,
    driver: {
      on: () => {},
      checkForUpdates: async () => ({ version: "2.0.0" }),
      downloadUpdate: async () => {},
      cancelDownload: () => {},
      quitAndInstall: () => {},
    },
    readActiveWork: () => [],
    stopStack: async () => {},
    restartStack: async () => {},
    saveBounds: () => {},
    moveToApplications: async () => false,
    capturePageState: () => bridge.capturePageState(),
    openExternal,
  });
  bridge.attach(win as unknown as BrowserWindow, () => origin, updater);
  expect(handle.mock.calls[0][0]).toBe("desktop-update");
  const handler = handle.mock.calls[0][1];
  return {
    contents, frame, openExternal,
    invoke: (action: unknown, senderFrame = frame) => handler({ senderFrame }, action),
    reply: (requestId: unknown, payload: unknown, senderFrame = frame) => {
      ipc.emit("desktop-update-capture", { senderFrame }, requestId, payload);
    },
    capture: (timeoutMs?: number) => {
      const result = bridge.capturePageState(timeoutMs);
      expect(send).toHaveBeenLastCalledWith("desktop-update-capture-request", expect.any(String));
      return { result, requestId: send.mock.calls.at(-1)?.[1] };
    },
  };
}

it("accepts a capture only for its request ID and current frame", async () => {
  const { capture, frame, reply } = attach();
  const { result, requestId } = capture();
  const payload = { path: "/chat?thread=1", drafts: { "sample::": "  unsent text  " } };
  reply("different-request", null);
  reply(1, null);
  reply(requestId, null, { ...frame });
  reply(requestId, payload);
  await expect(result).resolves.toEqual(payload);
});

it.each([[null], [[]], ["invalid"]])("returns null for invalid capture payload %j", async (payload) => {
  const { capture, reply } = attach();
  const { result, requestId } = capture();
  reply(requestId, payload);
  await expect(result).resolves.toBeNull();
});

it("cancels a pending capture on cross-document main-frame navigation", async () => {
  const { capture, contents, reply } = attach();
  const payload = { path: "/chat" };
  const first = capture();
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  reply(first.requestId, payload);
  await expect(first.result).resolves.toEqual(payload);

  const second = capture();
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  reply(second.requestId, payload);
  await expect(second.result).resolves.toBeNull();

  const third = capture();
  reply(third.requestId, payload);
  await expect(third.result).resolves.toEqual(payload);
});

it("returns null when the renderer never replies", async () => {
  vi.useFakeTimers();
  try {
    const { result } = attach().capture(20);
    await vi.advanceTimersByTimeAsync(20);
    await expect(result).resolves.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("dispatches update actions from the current frame and blocks them during navigation", async () => {
  const { contents, frame, invoke, openExternal } = attach();
  await expect(invoke("state")).resolves.toMatchObject({ phase: "idle" });
  await expect(invoke("check", { ...frame })).resolves.toBeNull();
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await expect(invoke("check")).resolves.toBeNull();
  contents.emit("did-stop-loading");
  await expect(invoke("state")).resolves.toMatchObject({ phase: "idle" });
  await expect(invoke("check")).resolves.toMatchObject({ phase: "available", version: "2.0.0", card: true });
  await expect(invoke("later")).resolves.toMatchObject({ phase: "available", card: false });
  await expect(invoke("open-card")).resolves.toMatchObject({ phase: "available", card: true });
  await expect(invoke("release-notes")).resolves.toBeNull();
  expect(openExternal).toHaveBeenCalledWith("https://github.com/algodynai/mage/releases/tag/v2.0.0");
  fs.writeFileSync(path.join(userData, "desktop-update-drafts.json"), '{"sample::":"draft"}');
  await expect(invoke("take-drafts")).resolves.toEqual({ "sample::": "draft" });
  await expect(invoke("update")).resolves.toMatchObject({ phase: "downloading" });
  await expect(invoke("cancel")).resolves.toMatchObject({ phase: "available", card: false });
  await expect(invoke("unknown")).resolves.toBeNull();
});
