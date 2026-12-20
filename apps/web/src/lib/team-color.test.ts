import { expect, it } from "vitest";
import { teamHue } from "./team-color";

// Hues of the Teams page palette, from Tailwind's published OKLCH values for the same hex colors.
it.each([
  ["#ef4444", 25.331],
  ["#f97316", 47.604],
  ["#eab308", 86.047],
  ["#22c55e", 149.579],
  ["#14b8a6", 182.503],
  ["#3b82f6", 259.815],
  ["#6366f1", 277.117],
  ["#a855f7", 303.9],
  ["#ec4899", 354.308],
])("reads the OKLCH hue of %s as about %s degrees", (hex, hue) => {
  expect(teamHue(hex)).toBeCloseTo(hue, 0);
});

it("reads three-digit hex and any letter case", () => {
  expect(teamHue("#F00")).toBeCloseTo(29.23, 0);
  expect(teamHue("#ff0000")).toBeCloseTo(29.23, 0);
});

it.each([null, undefined, "", "blue", "gray", "#zzzzzz", "#6b7280", "#808080", "#ffffff", "#000000"])("treats %s as gray: no hue", (color) => {
  expect(teamHue(color)).toBeUndefined();
});
