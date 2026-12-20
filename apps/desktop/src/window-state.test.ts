import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readWindowBounds } from "./preferences.js";
import { fitWindowBounds, saveWindowBounds } from "./window-state.js";

const primary = { workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const secondary = { workArea: { x: 1440, y: 0, width: 1920, height: 1080 } };

describe("fitWindowBounds", () => {
  it("leaves placement to Electron when nothing is saved", () => {
    expect(fitWindowBounds(undefined, [primary, secondary], primary)).toBeUndefined();
  });

  it("keeps bounds that already fit on a connected secondary display", () => {
    const saved = { x: 1600, y: 100, width: 1000, height: 700 };
    expect(fitWindowBounds(saved, [primary, secondary], primary)).toEqual(saved);
  });

  it("centres on the primary work area when the saved display is gone", () => {
    const saved = { x: 9000, y: 100, width: 1000, height: 675 };
    expect(fitWindowBounds(saved, [primary], primary)).toEqual({ x: 220, y: 125, width: 1000, height: 675 });
  });

  it("shrinks bounds larger than the work area and keeps them inside", () => {
    const saved = { x: 0, y: 0, width: 2000, height: 1200 };
    expect(fitWindowBounds(saved, [primary], primary)).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
  });

  it("moves bounds that hang off the display edge fully inside", () => {
    const saved = { x: 1300, y: 700, width: 800, height: 600 };
    expect(fitWindowBounds(saved, [primary], primary)).toEqual({ x: 640, y: 300, width: 800, height: 600 });
  });

  it("moves a window straddling two displays onto the one that holds most of it", () => {
    const saved = { x: 1300, y: 100, width: 1000, height: 600 };
    expect(fitWindowBounds(saved, [primary, secondary], primary)).toEqual({ x: 1440, y: 100, width: 1000, height: 600 });
  });
});

describe("saveWindowBounds", () => {
  let userData = "";
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(userData, { recursive: true, force: true });
  });

  it("writes the normal bounds, not the maximized ones", async () => {
    userData = await fs.mkdtemp(path.join(os.tmpdir(), "window-state-"));
    const win = {
      getBounds: () => ({ x: 0, y: 25, width: 1440, height: 875 }),
      getNormalBounds: () => ({ x: 200, y: 150, width: 900, height: 600 }),
    } as unknown as BrowserWindow;
    saveWindowBounds(userData, win);
    expect(readWindowBounds(userData)).toEqual({ x: 200, y: 150, width: 900, height: 600 });
  });

  it("logs one line and does not throw when the write fails", async () => {
    userData = await fs.mkdtemp(path.join(os.tmpdir(), "window-state-"));
    const blocker = path.join(userData, "file");
    await fs.writeFile(blocker, "");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const win = { getNormalBounds: () => ({ x: 1, y: 2, width: 300, height: 400 }) } as unknown as BrowserWindow;
    expect(() => saveWindowBounds(blocker, win)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
