import path from "node:path";
import { describe, expect, it } from "vitest";
import { getBuiltInSkillsDir, outsideArchive } from "../skills.js";

describe("getBuiltInSkillsDir", () => {
  it("resolves the gateway skill assets beside source or compiled code", () => {
    expect(getBuiltInSkillsDir()).toBe(
      path.resolve(import.meta.dirname, "../../../skills")
    );
  });
});

describe("outsideArchive", () => {
  it("points a path in the packed gateway at the copy on disk", () => {
    expect(outsideArchive("/Applications/Mage.app/Contents/Resources/gateway.asar/dist/skills"))
      .toBe("/Applications/Mage.app/Contents/Resources/gateway.asar.unpacked/dist/skills");
  });

  it.each([
    "/repo/apps/gateway/dist/skills",
    "/Applications/Mage.app/Contents/Resources/gateway.asar.unpacked/dist/skills",
  ])("keeps %s", (file) => {
    expect(outsideArchive(file)).toBe(file);
  });
});
