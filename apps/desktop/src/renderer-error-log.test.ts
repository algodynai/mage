import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachRendererErrorLog } from "./renderer-error-log.js";

const origin = "http://127.0.0.1:7000";
const record = { source: "page", name: "TypeError", message: "x is not a function", stack: ["at input (app.js:1:2)"], page: "chat" };
let userData: string;

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "mage-renderer-log-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-27T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(userData, { recursive: true, force: true });
});

function open() {
  const frame = { url: origin + "/chat/pom", origin, detached: false };
  const on = vi.fn();
  const ipcOn = vi.fn();
  const window = { webContents: { mainFrame: frame, getURL: () => frame.url, on, ipc: { on: ipcOn } } };
  attachRendererErrorLog(window as unknown as BrowserWindow, userData, "0.32.0", () => origin);
  const listener = (calls: unknown[][], name: string) => calls.find(([event]) => event === name)![1] as (...args: unknown[]) => void;
  return {
    report: (value: unknown, senderFrame: unknown = frame) => listener(ipcOn.mock.calls, "desktop-renderer-error")({ senderFrame }, value),
    gone: (details: unknown) => listener(on.mock.calls, "render-process-gone")({}, details),
    frame,
  };
}

const logFile = (name = "renderer-errors.log") => path.join(userData, "logs", name);
const lines = (name?: string) => fs.readFileSync(logFile(name), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));

it("appends one line with the time and app version, and only the known fields", () => {
  const { report } = open();

  report({ ...record, draft: "private diary" });
  report({ source: "rejection", name: "NonError", page: "chat" });

  expect(lines()).toEqual([
    { time: "2026-12-27T10:00:00.000Z", version: "0.32.0", ...record },
    { time: "2026-12-27T10:00:00.000Z", version: "0.32.0", source: "rejection", name: "NonError", page: "chat" },
  ]);
});

it("refuses a foreign frame and a value that is not a report", () => {
  const { report, frame } = open();

  report(record, { ...frame });
  report("private diary");
  report(null);

  expect(fs.existsSync(logFile())).toBe(false);
});

it("writes a line when the renderer process is gone", () => {
  open().gone({ reason: "oom", exitCode: 9 });

  expect(lines()).toEqual([
    { time: "2026-12-27T10:00:00.000Z", version: "0.32.0", source: "render-process-gone", reason: "oom", exitCode: 9 },
  ]);
});

it("limits one record to 8 KB", () => {
  open().report({ ...record, message: "m".repeat(20_000), stack: Array.from({ length: 500 }, (_, i) => `at frame${i} (app.js:1:2)`) });

  expect(fs.statSync(logFile()).size).toBeLessThanOrEqual(8 * 1024);
  expect(lines()[0].stack[0]).toBe("at frame0 (app.js:1:2)");
});

it("limits a record to 8 KB when its text fields are long and escape badly", () => {
  const long = "\u0000".repeat(5000);

  open().report({ source: long, name: long, message: long, page: long });

  expect(fs.statSync(logFile()).size).toBeLessThanOrEqual(8 * 1024);
});

it("moves a file larger than 1 MB aside and replaces the older one", () => {
  fs.mkdirSync(path.join(userData, "logs"));
  fs.writeFileSync(logFile("renderer-errors.1.log"), "oldest\n");
  const full = "x".repeat(1024 * 1024 + 1);
  fs.writeFileSync(logFile(), full);

  open().report(record);

  expect(fs.readFileSync(logFile("renderer-errors.1.log"), "utf8")).toBe(full);
  expect(lines()).toHaveLength(1);
});

it("prints one console line and continues when the write fails", () => {
  const printed = vi.spyOn(console, "error").mockImplementation(() => {});
  fs.writeFileSync(path.join(userData, "logs"), "a file where the folder must be");
  const { report } = open();

  expect(() => report(record)).not.toThrow();
  expect(printed).toHaveBeenCalledTimes(1);
});
