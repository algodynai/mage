import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sources = import.meta.glob<string>(["./**/*.css", "./**/*.tsx", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const noDragUnderDialogs = app.slice(app.indexOf("Electron reads only"), app.indexOf("no-drag !important"));

// The crafting screen is itself the open dialog, so its strip stays a drag region.
const inDialog = [".agent-crafting-drag"];

it("turns off every window drag region under a dialog, without a rule that matches every element", () => {
  const regions = Object.values(sources).flatMap((source) =>
    Array.from(source.matchAll(/([^{}]+)\{[^{}]*-webkit-app-region:\s*drag;/g), ([, selector]) => selector.trim().split(/\s+/).at(-1)!));
  expect(regions).toContain(".shell-toolbar");
  for (const region of regions) {
    if (inDialog.includes(region)) continue;
    expect(noDragUnderDialogs).toContain(region.endsWith("::before") ? ".desktop-window::before" : region);
  }
  expect(noDragUnderDialogs).not.toContain(".desktop-window *");
});
