import fs from "node:fs";
import path from "node:path";

const FILE_NAME = "desktop-preferences.json";
const WINDOW_BOUNDS_KEY = "windowBounds";

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ThemeChoice = "light" | "dark" | "system";

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === "light" || value === "dark" || value === "system";
}

function readPreferences(userData: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(userData, FILE_NAME), "utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return { ...value };
  } catch {
    // Use defaults if the file is missing or unreadable.
  }
  return {};
}

function writePreferences(userData: string, patch: { splash?: boolean; theme?: ThemeChoice; [WINDOW_BOUNDS_KEY]?: WindowBounds }): void {
  const data = { ...readPreferences(userData), ...patch };
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, FILE_NAME), `${JSON.stringify(data)}\n`);
}

export function readSplashPreference(userData: string): boolean {
  return readPreferences(userData).splash !== false;
}

export function writeSplashPreference(userData: string, splash: boolean): void {
  writePreferences(userData, { splash });
}

export function readThemePreference(userData: string): ThemeChoice | undefined {
  const { theme } = readPreferences(userData);
  return isThemeChoice(theme) ? theme : undefined;
}

export function writeThemePreference(userData: string, theme: ThemeChoice): void {
  writePreferences(userData, { theme });
}

export function readWindowBounds(userData: string): WindowBounds | undefined {
  const value = readPreferences(userData)[WINDOW_BOUNDS_KEY];
  if (typeof value !== "object" || value === null) return undefined;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  if ((width as number) <= 0 || (height as number) <= 0) return undefined;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

export function writeWindowBounds(userData: string, bounds: WindowBounds): void {
  writePreferences(userData, { [WINDOW_BOUNDS_KEY]: bounds });
}
