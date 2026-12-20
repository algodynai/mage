import type { BrowserWindow } from "electron";
import { writeWindowBounds, type WindowBounds } from "./preferences.js";

interface DisplayArea {
  workArea: WindowBounds;
}

function overlap(a: WindowBounds, b: WindowBounds): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Bounds to open the main window with, or `undefined` for Electron's default placement.
 * The window lands fully inside the work area of the display that holds most of the saved bounds.
 * When no display holds any of it (monitor removed), it is centred on the primary display.
 */
export function fitWindowBounds(saved: WindowBounds | undefined, displays: DisplayArea[], primary: DisplayArea): WindowBounds | undefined {
  if (!saved) return undefined;
  let best = primary;
  let bestOverlap = 0;
  for (const display of displays) {
    const area = overlap(saved, display.workArea);
    if (area > bestOverlap) {
      best = display;
      bestOverlap = area;
    }
  }
  const area = best.workArea;
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  if (bestOverlap === 0) {
    return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
  }
  return {
    x: Math.min(Math.max(saved.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(saved.y, area.y), area.y + area.height - height),
    width,
    height,
  };
}

/** Saves the window's normal (not maximized or full screen) bounds. Never throws, so it cannot block quitting. */
export function saveWindowBounds(userData: string, win: BrowserWindow): void {
  try {
    writeWindowBounds(userData, win.getNormalBounds());
  } catch {
    console.error("[desktop] Cannot save the window bounds.");
  }
}
