import { describe, expect, it } from "vitest";
import { drawableProgram } from "./ui-block.js";
import { uiLibrary } from "./ui-catalog.js";
import { drawingText } from "./ui-drawing.js";
import { hasPage } from "./ui-page.js";

/** The functions that the source check accepts, from the spec of ALG-1312. */
const FUNCTIONS = ["Count", "Sum", "Avg", "Min", "Max", "Round", "Abs", "Floor", "Ceil"];
const drawn = (source: string) => drawableProgram(source, { live: false, closed: true });
const named = (pattern: RegExp) => [...new Set([...drawingText.matchAll(pattern)].map((match) => match[1]!))];

describe("drawing text", () => {
  it("names each component of the catalog, and no other component", () => {
    const components = named(/\b([A-Z][A-Za-z]*)\(/g);
    expect(components.filter((name) => !name.startsWith("@")).sort()).toEqual(
      expect.arrayContaining(Object.keys(uiLibrary.components).sort()),
    );
    expect(components.filter((name) => !(name in uiLibrary.components) && !FUNCTIONS.includes(name) && name !== "ToAssistant")).toEqual([]);
  });

  it("names only the functions and the action that the source check accepts", () => {
    expect(named(/@([A-Za-z]+)/g).sort()).toEqual([...FUNCTIONS, "ToAssistant"].sort());
    for (const name of FUNCTIONS) {
      expect(drawn(`root = Stack([n])\nn = Stat("Beds", @${name}(${name === "Round" || name === "Abs" || name === "Floor" || name === "Ceil" ? "2" : "[1, 2]"}))`), name)
        .toMatchObject({ lost: false });
    }
    expect(drawn(`root = Stack([go])\ngo = Button("Send", @ToAssistant("Send it."))`)).toMatchObject({ lost: false });
  });

  it("has examples that draw with no lost part and make a page", () => {
    const examples = [...drawingText.matchAll(/^```openui-lang\n([\s\S]*?)^```$/gm)];
    expect(examples.length).toBeGreaterThan(0);
    for (const [block, source] of examples) {
      expect(drawn(source!)).toMatchObject({ lost: false });
      expect(hasPage(block)).toBe(true);
    }
  });
});
