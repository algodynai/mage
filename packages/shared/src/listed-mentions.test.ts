import { describe, expect, it } from "vitest";
import { listedMentions } from "./room-mentions.js";

const ids = ["pom", "pom@Mac-Studio", "sam", "sam-two", "night owl", "kit@mini.local", "Lee", "lee"];

describe("listedMentions", () => {
  it.each([
    ["@sam count the pears", ["sam"]],
    ["Ask @sam, then (@pom).", ["sam", "pom"]],
    ["@sam-two and @sam", ["sam-two", "sam"]],
    ["@pom@Mac-Studio look", ["pom@Mac-Studio"]],
    ["@pom@Mac-Studios look", []],
    ["@pom@elsewhere look", []],
    ["ask @night owl now", ["night owl"]],
    ["ask @kit@mini.local.", ["kit@mini.local"]],
    ["mail bob@sam or sam@pom.test", []],
    ["@samuel @sam_x @sam2 @sam-x", []],
    ["@SAM @Pom@mac-studio", ["sam", "pom@Mac-Studio"]],
    ["@Lee then @lee then @LEE", ["Lee", "lee"]],
    ["@nobody @", []],
  ])("finds the listed ids in %j", (text, expected) => {
    expect(listedMentions(text, ids).map(({ id }) => id)).toEqual(expected);
  });

  it("gives the place and length of each mention", () => {
    expect(listedMentions("hi @Sam!", ids)).toEqual([{ id: "sam", index: 3, length: 4 }]);
  });
});
