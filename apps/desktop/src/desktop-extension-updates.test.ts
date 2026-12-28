import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachDesktopExtensionUpdates } from "./desktop-extension-updates.js";

let userData: string;
beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-extension-updates-"));
});
afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

function attach() {
  const origin = "https://desktop.example";
  const frame = { url: `${origin}/settings`, origin, detached: false };
  const handle = vi.fn<(channel: string, handler: (event: { senderFrame: typeof frame }, action: unknown, value: unknown) => unknown) => void>();
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, getURL: () => frame.url, ipc: { handle } });
  attachDesktopExtensionUpdates({ webContents: contents } as unknown as BrowserWindow, userData, () => origin);
  expect(handle.mock.calls[0][0]).toBe("desktop-extension-updates");
  const handler = handle.mock.calls[0][1];
  return { contents, frame, invoke: (action: unknown, value?: unknown, senderFrame = frame) => handler({ senderFrame }, action, value) };
}

it("stores only sanitized extension dismissals and reads them from the next window", () => {
  const { invoke } = attach();
  const sha = "a".repeat(64);
  expect(invoke("get")).toEqual({});
  expect(invoke("set", {
    sample: sha.toUpperCase(),
    broken: "invalid",
    numeric: 10,
    "": sha,
    constructor: sha,
  })).toEqual({ sample: sha });
  expect(attach().invoke("get")).toEqual({ sample: sha });
  expect(invoke("set", [sha])).toEqual({});
  expect(invoke("get")).toEqual({});
  expect(invoke("unknown")).toBeUndefined();
});

it("rejects untrusted frames and blocks IPC only during cross-document main-frame navigation", () => {
  const { contents, frame, invoke } = attach();
  const sha = "b".repeat(64);
  expect(invoke("get", undefined, { ...frame })).toBeUndefined();
  frame.origin = "https://other.example";
  expect(invoke("set", { sample: sha })).toBeUndefined();
  frame.origin = "https://desktop.example";
  expect(invoke("get")).toEqual({});

  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  expect(invoke("set", { sample: sha })).toEqual({ sample: sha });

  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  contents.emit("did-frame-navigate", {}, "", 200, "", false);
  expect(invoke("get")).toBeUndefined();
  expect(invoke("set", {})).toBeUndefined();
  contents.emit("did-frame-navigate", {}, "", 200, "", true);
  expect(invoke("get")).toEqual({ sample: sha });

  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(invoke("get")).toBeUndefined();
  contents.emit("did-stop-loading");
  expect(invoke("get")).toEqual({ sample: sha });
});
