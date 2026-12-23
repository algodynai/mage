import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  readDismissedExtensionUpdates,
  readSplashPreference,
  readThemePreference,
  readWindowBounds,
  writeDismissedExtensionUpdates,
  writeSplashPreference,
  writeThemePreference,
  writeWindowBounds,
} from "./preferences.js";

it.each([[null, true], ["{", true], ['{"splash":0}', true], ['{"splash":true}', true], ['{"splash":false}', false]])(
  "reads splash preference %s as %s", async (content, enabled) => {
    const userData = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-preferences-"));
    try {
      if (content !== null) await fs.writeFile(path.join(userData, "desktop-preferences.json"), content);
      expect(readSplashPreference(userData)).toBe(enabled);
    } finally {
      await fs.rm(userData, { recursive: true, force: true });
    }
  },
);

it("imports a theme without changing the splash choice", async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-preferences-"));
  try {
    await fs.writeFile(path.join(userData, "desktop-preferences.json"), '{"splash":false}');
    expect(readThemePreference(userData)).toBeUndefined();
    writeThemePreference(userData, "system");
    expect(readSplashPreference(userData)).toBe(false);
    expect(readThemePreference(userData)).toBe("system");
    writeSplashPreference(userData, true);
    expect(readSplashPreference(userData)).toBe(true);
    expect(readThemePreference(userData)).toBe("system");
  } finally {
    await fs.rm(userData, { recursive: true, force: true });
  }
});

async function withUserData(run: (userData: string) => void | Promise<void>): Promise<void> {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-preferences-"));
  try {
    await run(userData);
  } finally {
    await fs.rm(userData, { recursive: true, force: true });
  }
}

it("round trips window bounds and keeps splash and theme", () =>
  withUserData(async (userData) => {
    expect(readWindowBounds(userData)).toBeUndefined();
    await fs.writeFile(path.join(userData, "desktop-preferences.json"), '{"splash":false,"theme":"dark"}');
    writeWindowBounds(userData, { x: -1400, y: 30, width: 900, height: 700 });
    expect(readWindowBounds(userData)).toEqual({ x: -1400, y: 30, width: 900, height: 700 });
    expect(readSplashPreference(userData)).toBe(false);
    expect(readThemePreference(userData)).toBe("dark");
    writeSplashPreference(userData, true);
    writeThemePreference(userData, "light");
    expect(readWindowBounds(userData)).toEqual({ x: -1400, y: 30, width: 900, height: 700 });
  }));

it.each([
  ["broken JSON", "{"],
  ["a missing field", '{"windowBounds":{"x":1,"y":2,"width":3}}'],
  ["a string value", '{"windowBounds":{"x":"1","y":2,"width":300,"height":400}}'],
  ["a null value", '{"windowBounds":{"x":null,"y":2,"width":300,"height":400}}'],
  ["a zero width", '{"windowBounds":{"x":1,"y":2,"width":0,"height":400}}'],
  ["a negative height", '{"windowBounds":{"x":1,"y":2,"width":300,"height":-5}}'],
  ["an array", '{"windowBounds":[1,2,300,400]}'],
  ["a non-object", '{"windowBounds":"big"}'],
])("reads window bounds with %s as undefined", (_name, content) =>
  withUserData(async (userData) => {
    await fs.writeFile(path.join(userData, "desktop-preferences.json"), content);
    expect(readWindowBounds(userData)).toBeUndefined();
  }));

it("round trips dismissed extension updates and keeps other preferences", () =>
  withUserData(async (userData) => {
    expect(readDismissedExtensionUpdates(userData)).toEqual({});
    await fs.writeFile(path.join(userData, "desktop-preferences.json"), '{"splash":false,"theme":"dark"}');
    const dismissed = { mcp: "a".repeat(64), exa: "b".repeat(64) };
    writeDismissedExtensionUpdates(userData, dismissed);
    expect(readDismissedExtensionUpdates(userData)).toEqual(dismissed);
    expect(readSplashPreference(userData)).toBe(false);
    expect(readThemePreference(userData)).toBe("dark");
    writeSplashPreference(userData, true);
    expect(readDismissedExtensionUpdates(userData)).toEqual(dismissed);
  }));

it("drops malformed entries when reading or writing dismissed extension updates", () =>
  withUserData(async (userData) => {
    const valid = "a".repeat(64);
    await fs.writeFile(
      path.join(userData, "desktop-preferences.json"),
      JSON.stringify({
        dismissedExtensionUpdates: {
          mcp: valid,
          badNum: 123,
          empty: "",
          badNull: null,
          shortHex: "abc123",
          constructor: valid,
        },
      }),
    );
    expect(readDismissedExtensionUpdates(userData)).toEqual({ mcp: valid });
    await fs.writeFile(path.join(userData, "desktop-preferences.json"), '{"dismissedExtensionUpdates":["mcp"]}');
    expect(readDismissedExtensionUpdates(userData)).toEqual({});
  }));
