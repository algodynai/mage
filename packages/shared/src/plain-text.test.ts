import { describe, expect, it } from "vitest";
import { cannotBeDrawn, livePlainText, plainText, plainTextComponents, previewText } from "./plain-text.js";
import { uiLibrary } from "./ui-catalog.js";
import { allComponentsMessage } from "./testing/all-components.fixture.js";
import { buttonMessage } from "./testing/button.fixture.js";
import { controlsMessage } from "./testing/controls.fixture.js";

const block = (source: string) => `\`\`\`openui-lang\n${source}\n\`\`\``;

const ALL_COMPONENTS = `Here is the garden plan.

**Spring beds**

Sow **kale** first with \`rows\` apart.

On track

---

**Trays:** 12 (of 20 ordered)

1. Water early
2. **Shade** at noon

**Planting script**

\`\`\`sh
sow --crop kale
\`\`\`

- **Kale** · Days: 55
- **Leek** · Days: 120

**Raised bed** (my pick, Warm)
- Drainage: ✓ fast

**Ground**
- Drainage: ✗ slow

- **Kale: 55 days**
- Leek: 90–120 days

Limit: 100 days

**Compost:** 30 kg / 50 kg

1. **Order seeds** (done, Mon): From the co-op
2. **Sow** (current)
3. **Thin** (next)
4. **Net** (failed)

**Why these crops**

Both take frost.

Tell me if the order is wrong.`;

describe("plainText", () => {
  it("writes all 16 components of a block as text between the words around it", () => {
    expect(plainText(allComponentsMessage)).toBe(ALL_COMPONENTS);
  });

  it("gives the same message back when it has no block", () => {
    const text = "Use openui-lang like this:\r\n\n```sh\nls\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- item\n\n  ```openui-lang\n  root = Stack([])\n  ```\n";
    expect(plainText(text)).toBe(text);
  });

  it("has a text for every component of the catalog", () => {
    expect([...plainTextComponents].sort()).toEqual(Object.keys(uiLibrary.components).sort());
  });
});

const NOT_DRAWN = "This visual could not be drawn.";
const PART_LOST = "A part of this visual could not be drawn.";
const around = (middle: string) => `Before.\n\n${middle}\n\nAfter.`;
const withKept = (statements: string) => block(`root = Stack([kept, other])\nkept = Text("Kept")\n${statements}`);
/** A chain of `depth` panels, one in the other. */
const nested = (depth: number) => Array.from({ length: depth }, (_, i) => `${i ? `p${i}` : "root"} = Panel([p${i + 1}])`)
  .concat(`p${depth} = Text("x")`).join("\n");

describe("plainText of a broken, cut or too large block", () => {
  it.each<[string, string]>([
    ["has no root", 'a = Text("x")'],
    ["is over the byte limit", `root = Text("${"x".repeat(51_200)}")`],
    ["is over the depth limit", nested(21)],
    ["is over the node limit", `root = Stack([${"a,".repeat(200)}a])\na = Stack([${"b,".repeat(200)}b])\nb = Text("x")`],
    ["is over the character limit", `root = Stack([${"a,".repeat(20)}a])\na = Text("${"x".repeat(10_000)}")`],
    ["has a query", 'root = Text(Query("list_trays"))'],
    ["calls a closed built-in", 'root = Text(@First(["a"]))'],
    ["has only an unknown component", 'root = Rocket("x")'],
    ["has only a Compare with a wrong value", 'root = Compare([{name: "A"}], [{point: "P", values: [5]}])'],
  ])("says that a block which %s cannot be drawn", (_, source) => {
    expect(plainText(around(block(source)))).toBe(around(NOT_DRAWN));
  });

  it.each<[string, string]>([
    ["an unknown component", 'other = Rocket("x")'],
    ["a Compare with a wrong value", 'other = Compare([{name: "A"}, {name: "B"}], [{point: "P", values: ["a", 5]}])'],
    ["a chart without one value for each label", 'other = BarChart(["Kale", "Leek"], [5])'],
    ["a table with a short row", 'other = Table(["Crop", "Days"], [["Kale"]])'],
    ["a name without a statement", ""],
  ])("keeps the other parts of a block with %s", (_, statements) => {
    expect(plainText(around(withKept(statements)))).toBe(around(`Kept\n\n${PART_LOST}`));
  });

  it("keeps the whole parts of a block that the end of the reply cuts", () => {
    expect(plainText('Before.\n\n```openui-lang\nroot = Stack([a, b])\na = Text("One")\nb = Text("Tw'))
      .toBe(`Before.\n\nOne\n\n${PART_LOST}`);
  });

  it("counts the line about a lost part in the limit of one block", () => {
    const rows = Array.from({ length: 200 }, () => '["a","b"]').join(",");
    const source = `root = Stack([t, missing])\nt = Table(["n", "${"c".repeat(986)}"], [${rows}])`;
    expect(plainText(block(source)).length).toBeLessThanOrEqual(200_000);
  });

  it("stops a table which would give a very long text, in less than one second", () => {
    const rows = Array.from({ length: 300 }, () => '["a","b"]').join(",");
    const start = performance.now();
    expect(plainText(around(block(`root = Table(["n", "${"c".repeat(1_000)}"], [${rows}])`)))).toBe(around(NOT_DRAWN));
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("previewText", () => {
  it("keeps the text of the reply and leaves the block out", () => {
    expect(previewText(allComponentsMessage)).toBe("Here is the garden plan.\n\nTell me if the order is wrong.");
  });

  it("gives the text of the blocks when the reply has no other text", () => {
    expect(previewText(`${block('root = Text("Sow now")')}\n`)).toBe("Sow now");
  });

  it("gives the same message back when it has no block", () => {
    const text = "```sh\nls openui-lang\n```\n";
    expect(previewText(text)).toBe(text);
  });
});

describe("livePlainText", () => {
  const reply = around(block('root = Stack([a])\na = Text("Sow now")'));

  it("never shows a fence or source while a reply grows one character at a time", () => {
    const shown = Array.from({ length: reply.length }, (_, end) => livePlainText(reply.slice(0, end + 1)));
    for (const text of shown) expect(text).not.toMatch(/[`~]|openui|root|Stack|Text\(/);
    expect(shown.at(-1)).toBe(around("Sow now"));
  });

  it("shows a block when its closing fence is there, and not before", () => {
    const open = 'Before.\n\n```openui-lang\nroot = Text("Sow now")\n';
    expect(livePlainText(open).trim()).toBe("Before.");
    expect(livePlainText(`${open}\`\`\``)).toBe("Before.\n\nSow now");
  });

  it("holds back only a last line that can become the opening fence", () => {
    expect(livePlainText("Run this:\n``")).toBe("Run this:\n");
    expect(livePlainText("Run this:\n```openu")).toBe("Run this:\n");
    expect(livePlainText("Run this:\n```sh")).toBe("Run this:\n```sh");
    const closed = "```sh\nls\n```";
    expect(livePlainText(closed)).toBe(closed);
    const table = "| a | b |\n|---|---|\n| 1 | 2 |\n`ls` lists";
    expect(livePlainText(table)).toBe(table);
  });
});

describe("plainText of a LineChart", () => {
  it("writes one line for each series, with the unit one time and a dash for a gap", () => {
    const source = 'root = LineChart(["Mon", "Tue", "Wed"], [{name: "Kale", values: [9, 11, null]}, {name: "Leek", values: [-2, 0.456, 1200]}], "kg")';
    expect(plainText(block(source)))
      .toBe("- **Kale** (kg): Mon 9 · Tue 11 · Wed –\n- **Leek** (kg): Mon -2 · Tue 0.456 · Wed 1,200");
  });

  it("writes a tiny value short", () => {
    expect(plainText(block('root = LineChart(["a"], [{name: "N", values: [1e-80]}])'))).toBe("- **N**: a 1e-80");
  });

  it("keeps a very small value", () => {
    expect(plainText(block('root = LineChart(["a"], [{name: "N", values: [0.001]}])'))).toBe("- **N**: a 0.001");
  });

  it("never gives a value to another label in a reply that still grows", () => {
    const source = 'root = LineChart(["Mon", "Tue"], [{name: "Kale", values: [1, "bad", 2]}])';
    expect(livePlainText(`${block(source)}\nMore`)).toBe(`${NOT_DRAWN}\n\nMore`);
  });

  it("never gives a value to another label when the parser leaves one out", () => {
    const source = 'root = LineChart(["Mon", "Tue"], [{name: "Kale", values: [1, "bad", 2]}])';
    expect(plainText(block(source))).toBe(NOT_DRAWN);
  });
});

const kitchen = (nodes: string, links: string) => block(`root = Flow([${nodes}], [${links}])`);
const shop = '{id: "shop", label: "Shop", detail: "Takes the order", main: true}';
const cook = '{id: "cook", label: "Kitchen"}';

describe("plainText of a Flow", () => {
  it("writes one line for each part, then one for each link", () => {
    const links = '{from: "shop", to: "cook", label: "order"}, {from: "cook", to: "shop", back: true}';
    expect(plainText(kitchen(`${shop}, ${cook}`, links))).toBe(
      "- **Shop** (main): Takes the order\n- **Kitchen**\n- Shop → Kitchen: order\n- Kitchen → Shop");
  });

  it.each<[string, string, string]>([
    ["no part", "", ""],
    ["two parts with one ID", `${shop}, {id: "shop", label: "Stall"}`, ""],
    ["a link to a part that does not exist", shop, '{from: "shop", to: "cook"}'],
    ["a link that is null", `${shop}, ${cook}`, "null"],
    ["a link without its end", `${shop}, ${cook}`, '{from: "shop"}'],
    ["a link without its start", `${shop}, ${cook}`, '{to: "cook"}'],
    ["a link that is not an object", `${shop}, ${cook}`, '"shop"'],
    ["a label over 200 characters", `{id: "a", label: "${"x".repeat(201)}"}`, ""],
    ["a detail over 200 characters", `{id: "a", label: "A", detail: "${"x".repeat(201)}"}`, ""],
    ["a link label over 200 characters", `${shop}, ${cook}`, `{from: "shop", to: "cook", label: "${"x".repeat(201)}"}`],
    ["more than 100 parts", Array.from({ length: 101 }, (_, i) => `{id: "p${i}", label: "P"}`).join(), ""],
    ["more than 200 links", cook, Array(201).fill('{from: "cook", to: "cook"}').join()],
  ])("cannot be written with %s", (_, nodes, links) => {
    expect(plainText(kitchen(nodes, links))).toBe(NOT_DRAWN);
  });

  it("can be written at its limits", () => {
    const nodes = Array.from({ length: 100 }, (_, i) => `{id: "p${i}", label: "${"x".repeat(200)}"}`).join();
    const links = Array(200).fill('{from: "p0", to: "p1"}').join();
    expect(plainText(kitchen(nodes, links))).toContain("- **x");
  });
});

describe("plainText of a Mockup", () => {
  it("tells the reader to open Mage, and does not read the HTML", () => {
    expect(plainText(block('root = Mockup("<h1>Order seeds</h1><script>go()</script>", "phone")')))
      .toBe("A mockup. Open it in Mage.");
  });
});

describe("plainText of a Diagram", () => {
  it("writes the source in a mermaid code fence that the source cannot close", () => {
    expect(plainText(block('root = Diagram("sequenceDiagram\\n A->>B: hi")')))
      .toBe("```mermaid\nsequenceDiagram\n A->>B: hi\n```");
    expect(plainText(block(`root = Diagram("stateDiagram-v2\\n ${"\\u0060".repeat(3)}")`)))
      .toBe("````mermaid\nstateDiagram-v2\n ```\n````");
  });
});

const CONTROLS = `Here is the watering plan.

- Raised beds (preset)
- Pots

- **Kale** (preset, recommended): Hardy in frost.
- **Leek**

**Label language:**
- English
- French

**Count the rain:** on

**Weekly cap:** $60 ($20 to $100)

**Note:** North side first

- Used: $30
- Cap: $60

Well below the cap.

Beds get water at dawn.

Tell me if the cap is wrong.`;

describe("plain text of the controls", () => {
  it("writes each control with its start value, and computed parts with their results", () => {
    expect(plainText(controlsMessage)).toBe(CONTROLS);
  });

  it.each([
    ['root = Toggle("Empty the Trash", $a)\n$a = true', "**Empty the Trash:** on"],
    ['root = Toggle("Empty the Trash", $a)', "**Empty the Trash:** off"],
    ['root = Input("Note", $a)', "**Note:** –"],
    ['root = Select("Answer languages", [{value: "en", label: "English only"}], $a)\n$a = "en"', "**Answer languages:**\n- English only (preset)"],
    ['root = Choice([{value: "a", label: "Start the worker", description: "Test widget only.", recommended: true}], $a)\n$a = "a"', "- **Start the worker** (preset, recommended): Test widget only."],
    ['root = Tabs([{value: "a", label: "Help center covers it"}], $a)', "- Help center covers it (preset)"],
    ['root = Stack([s, t])\n$n = 70\ns = Slider("Seats", 2, 9, $n)\nt = Text("Seats: " + $n)', "**Seats:** 9 (2 to 9)\n\nSeats: 9"],
    ['root = Stack([t])\n$on = true\nt = Text($on ? "on" : "off")', "on"],
  ])("writes %j", (source, expected) => {
    expect(plainText(block(source))).toBe(expected);
  });

  const many = (count: number, item: string) => Array(count).fill(item).join(",");

  it.each([
    ["a computed option value inside a condition", 'root = Tabs(true ? [{value: $x + "!", label: "A"}] : [], $t)'],
    ["a computed value below a plain one of the same name", 'root = Tabs([{value: "a", value: $x + "!", label: "A"}], $t)'],
    ["a long option inside a condition, with many uses", `root = Stack([c, l])\nc = Tabs(true ? [{value: "${"v".repeat(2_200)}", label: "A"}] : [], $t)\nl = List([${many(100, "$t")}])`],
    ["a list of numbers that becomes a text", `root = Text("got: " + [${many(9_000, "n")}])\nn = -1.7976931348623157e308`],
  ])("says that a block with %s cannot be drawn", (_name, source) => {
    expect(plainText(block(source))).toBe("This visual could not be drawn.");
  });

  it("keeps a function inside the values of a chart", () => {
    expect(plainText(block('root = BarChart(["A", "B"], [@Round(1.5), big])\nbig = @Max([3, 4])'))).toBe("- A: 2\n- B: 4");
  });

  it("rejects many controls over one long list of aliases fast", () => {
    const aliases = Array.from({ length: 400 }, (_, i) => `x${i} = x${i + 1}`).join("\n");
    const source = `root = Stack([${many(500, "c")}])\nc = Tabs(o, $t)\no = [${many(500, "x0")}]\n${aliases}\nx400 = {value: "a", label: "A"}\n`
      + Array.from({ length: 500 }, (_, i) => `d${i} = Tabs(o, $t)`).join("\n");
    const started = performance.now();
    expect(plainText(block(source))).toBe("This visual could not be drawn.");
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("leaves out a control that cannot draw, with the line", () => {
    expect(plainText(block('root = Stack([t, s])\nt = Text("Sow")\ns = Slider("Seats", 5, 5, $n)')))
      .toBe("Sow\n\nA part of this visual could not be drawn.");
  });

  it("says that a block with a computed start value cannot be drawn", () => {
    expect(plainText(block('root = Text("x")\n$a = 1 + 2'))).toBe("This visual could not be drawn.");
  });
});

describe("plain text of a button", () => {
  const block = (source: string) => plainText("```openui-lang\n" + source + "\n```");

  it("shows each label in brackets and not the sentence or its hidden data", () => {
    expect(plainText(buttonMessage)).toBe(
      "Here is the order.\n\n**Trays:** 3 (1 to 9)\n\n[Order the seeds]\n\n[Wait a week]\n\n[Not now]\n\nPress one when you are ready.");
  });

  it("leaves out a button without a label or with an action that is not one sentence", () => {
    expect(block('root = Stack([a, b])\na = Button("Yes", "primary")\nb = Button("No")'))
      .toBe("[No]\n\nA part of this visual could not be drawn.");
    expect(block('root = Stack([a, b])\na = Button()\nb = Button("No")'))
      .toBe("[No]\n\nA part of this visual could not be drawn.");
  });

  it.each([
    ["an action around the sentence", 'root = Button("Go", Action([@ToAssistant("go")]))'],
    ["another function", 'root = Button("Go", @Set($a, 1))'],
    ["a sentence over the text limit", `root = Button("Go", @ToAssistant(s + s + s + s + s))\ns = "${"x".repeat(45_000)}"`],
  ])("does not draw %s", (_name, source) => {
    expect(block(source)).toBe("This visual could not be drawn.");
  });
});

describe("cannotBeDrawn", () => {
  const drawn = (code: string) => !cannotBeDrawn({ code, closed: true });

  it("is true for a block with no drawing, and false for one that only loses a part", () => {
    for (const code of ["hello", "root = Card([])", "root = Stack([send]\nsend = Button(\"Yes"]) expect(drawn(code), code).toBe(false);
    expect(drawn('root = Text("Two gates")')).toBe(true);
    expect(drawn('root = Stack([a, b])\na = Text("Kept")\nb = Nothing()')).toBe(true);
  });
});
