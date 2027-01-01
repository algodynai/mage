// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryAllByRole, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { MessageBody } from "./MessageBody";
import { plainText } from "@mage/shared/plain-text";
import { allComponentsMessage } from "../../../../../packages/shared/src/testing/all-components.fixture";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const fence = (source: string) => "```openui-lang\n" + source + "\n```";

function mount(initial: string, live = false) {
  const [text, setText] = createSignal(initial);
  const [running, setRunning] = createSignal(live);
  dispose = render(() => <MessageBody class="answer" text={text()} options={{ copyCode: true }}
    drawing={{ live: running() }} />, document.body);
  return { element: document.querySelector<HTMLElement>(".answer")!, setText, setRunning };
}

function expectOrder(...elements: Element[]) {
  for (let index = 1; index < elements.length; index++) {
    expect(elements[index - 1].compareDocumentPosition(elements[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

it("draws a block between the text before it and the text after it", async () => {
  const { element } = mount(`Before the block.\n\n${fence('root = Stack([h, s])\nh = Heading("Seed order")\ns = Stat("Trays", 12)')}\n\nAfter the block.`);
  const heading = await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(getByText(element, "Trays")).toBeTruthy();
  expect(getByText(element, "12")).toBeTruthy();
  expectOrder(getByText(element, "Before the block."), heading, getByText(element, "After the block."));
  expect(element.textContent).not.toContain("root =");
});

const streamed = `The plan.\n\n${fence('root = Stack([h, s])\nh = Heading("Seed order")\ns = Stat("Trays", 12)')}\n\nDone.`;

it("never shows a fence or the source of a block while the text grows one character at a time", async () => {
  for (const marks of [["```openui-lang", "```"], ["````openui-lang", "````"], ["~~~openui-lang", "~~~"]]) {
    const source = streamed.replace("```openui-lang", marks[0]).replace(/```(?=\n\nDone)/, marks[1]);
    const { element, setText } = mount("", true);
    for (let end = 1; end <= source.length; end++) {
      setText(source.slice(0, end));
      await Promise.resolve();
      expect(element.textContent, source.slice(0, end)).not.toMatch(/[`~]|openui|root|Stack|Heading\(|Stat\(/);
    }
    await waitFor(() => expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy());
    expect(getByText(element, "Done.")).toBeTruthy();
    dispose?.();
    document.body.replaceChildren();
  }
});

it("shows a cut opening line of a finished reply as code", () => {
  const { element } = mount("Half.\n\n```open");
  expect(element.querySelector("code")).toBeTruthy();
});

const FALLBACK = "This visual could not be drawn.";
const PARTIAL = "A part of this visual could not be drawn.";
const around = (source: string) => `Before.\n\n${fence(source)}\n\nAfter.`;

it.each([
  ["no root", 'h = Heading("Seed order")'],
  ["source that cannot be parsed", "root = = ] ) ("],
  ["a root that is not a component", "root = 12"],
  ["an unknown root component", 'root = Sprout("x")'],
  ["nothing", ""],
])("shows a placeholder while live and then the fallback for %s", async (_name, source) => {
  const { element, setRunning } = mount(around(source), true);
  expect(await waitFor(() => getByText(element, "Drawing…"))).toBeTruthy();
  expect(queryByText(element, FALLBACK)).toBeNull();
  setRunning(false);
  await waitFor(() => getByText(element, FALLBACK));
  expect(queryByText(element, "Drawing…")).toBeNull();
  expectOrder(getByText(element, "Before."), getByText(element, FALLBACK), getByText(element, "After."));
  expect(element.textContent).toBe(`Before.\n${FALLBACK}After.\n`);
});

const draws = 'root = Stack([h])\nh = Heading("Seed order")';
const ten = (name: string) => `[${Array(10).fill(name).join(",")}]`;
const nested = (depth: number) => "root = " + "Stack([".repeat(depth - 1) + 'Heading("Seed order")' + "])".repeat(depth - 1);
/** Names of names: the drawing grows tenfold with each line. */
const tenfold = (value: (items: string) => string, last: string) =>
  ["a", "b", "c", "d", "e"].map((name, index, names) => `${name} = ${value(ten(names[index + 1] ?? "f"))}`).join("\n") + `\n${last}`;

it.each([
  ["a source over 50 KB", `${draws}\n// ${"é".repeat(25_600)}`],
  ["21 components in each other", nested(21)],
  ["21 components in each other through names", Array.from({ length: 20 }, (_, i) => `${i ? "s" + i : "root"} = Stack([s${i + 1}])`).join("\n") + '\ns20 = Heading("Seed order")'],
  ["many components from names", `root = Stack(${ten("a")})\n${tenfold((items) => `Stack(${items})`, 'f = Heading("x")')}`],
  ["many objects from names", `root = Timeline(${ten("a")})\n${tenfold((items) => `{title: ${items}}`, 'f = {title: "x"}')}`],
  ["many lists that end in an undefined name", `root = Stack(${ten("a")})\n${tenfold((items) => items, "g = 1")}`],
  ["a name that refers to itself", "root = Stack([a])\na = Stack([a])"],
  ["names that refer to each other", "root = Stack([a])\na = Stack([b])\nb = Stack([a])"],
  ["a name that the root does not use and that refers to itself", `${draws}\nx = [x]`],
  ["brackets too deep to check", `root = Stack(${"[".repeat(30_000)}`],
  ["a $ variable", `$shade = "red"\n${draws}`],
  ["a read of a $ variable", 'root = Stack([Heading($shade)])'],
  ["an @ function", 'root = Stack([Stat("Trays", @Round(1.5))])'],
  ["a query", `${draws}\nrows = Query("list_trays", {}, [])`],
  ["a mutation", `${draws}\nsave = Mutation("save_tray", {})`],
  ["a tool call in a prop", 'root = Stack([Stat("Trays", Query("list_trays"))])'],
  ["an action", 'root = Stack([Heading("Order"), Action([@ToAssistant("go")])])'],
  ["a plain action", `${draws}\nbuy = Action([])`],
  ["an operator", 'root = Stack([Stat("Trays", 1 + 2)])'],
  ["a comparison", 'root = Stack([Stat("Trays", 1 > 2)])'],
  ["a minus before a name", `${draws}\nx = -h`],
  ["a condition", 'root = Stack([Stat("Trays", true ? 1 : 2)])'],
  ["a field of a name", `${draws}\nx = h.text`],
  ["an index of a name", `${draws}\nx = h[0]`],
])("shows the fallback, sends nothing and still reacts for %s", async (_name, source) => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  for (const live of [true, false]) {
    const { element, setText } = mount(around(source), live);
    await waitFor(() => getByText(element, FALLBACK));
    expect(queryByRole(element, "heading")).toBeNull();
    setText("A later reply.");
    expect(element.textContent).toBe("A later reply.\n");
    dispose?.();
    document.body.replaceChildren();
  }
  expect(request).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it.each([
  ["a negative number", 'root = Stack([h, s])\nh = Heading("Seed order")\ns = Stat("Frost", -5)', "-5"],
  ["20 components in each other", nested(20), "Seed order"],
])("draws %s", async (_name, source, shown) => {
  const { element } = mount(around(source));
  await waitFor(() => getByText(element, shown));
  expect(queryByText(element, FALLBACK)).toBeNull();
});

const beside = (bad: string) => `root = Stack([h, bad])\nh = Heading("Seed order")\n${bad}`;

it.each([
  ["an unknown component", beside('bad = Sprout("x")')],
  ["an undefined name", 'root = Stack([h, bad])\nh = Heading("Seed order")'],
  ["a wrong required value", beside("bad = Heading(12)")],
  ["a missing required value", beside("bad = Stat()")],
  ["a wrong value inside a list", beside('bad = List(["Kale", 4])')],
  ["a cut last statement", 'root = Stack([h, bad])\nh = Heading("Seed order")\nbad = Stat("Trays", 4'],
])("draws the other parts, and one line below them when finished, for %s", async (_name, source) => {
  const { element, setRunning } = mount(around(source), true);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryByText(element, PARTIAL)).toBeNull();
  setRunning(false);
  const line = await waitFor(() => getByText(element, PARTIAL));
  expectOrder(getByText(element, "Before."), getByRole(element, "heading", { name: "Seed order" }), line, getByText(element, "After."));
  expect(queryByText(element, FALLBACK)).toBeNull();
});

it.each([
  ["number", 'n = Stat("Trays", 4'],
  ["text", 'n = Stat("Trays", "4'],
  ["bare value at the end of the reply", "n = 4"],
])("leaves out a statement that a finished reply cuts: %s", async (_name, cut) => {
  const { element } = mount(`Before.\n\n\`\`\`openui-lang\nroot = Stack([h, n])\nh = Heading("Seed order")\n${cut}`);
  await waitFor(() => getByText(element, PARTIAL));
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
  expect(queryByText(element, "4")).toBeNull();
});

it("keeps the last statement of a reply that ends after a complete line", async () => {
  const { element } = mount('```openui-lang\nroot = Stack([s])\ns = Stat("Trays", 45)\n');
  await waitFor(() => getByText(element, "45"));
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("shows only the fallback when no part is left", async () => {
  const { element } = mount(around('root = Stack([Sprout("x"), Stack([missing])])'));
  await waitFor(() => getByText(element, FALLBACK));
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it.each([
  ["a wrong optional prop", 'root = Stack([h], "sideways")\nh = Heading("Seed order", 9)'],
  ["a wrong optional prop inside a list entry", 'root = Stack([h, t])\nh = Heading("Seed order")\nt = Timeline([{title: "Sow", state: "soon"}])'],
])("uses the default without a line for %s", async (_name, source) => {
  const { element } = mount(around(source));
  await waitFor(() => getByRole(element, "heading", { name: "Seed order", level: 2 }));
  expect(queryByText(element, PARTIAL)).toBeNull();
});

const texts = (elements: Element[]) => elements.map((element) => element.textContent);
const rowTexts = (element: HTMLElement) => getAllByRole(element, "row").map((row) =>
  texts([...row.querySelectorAll<HTMLElement>('[role="rowheader"], [role="columnheader"], [role="cell"], th, td')]));

const compare = (rows: string) => `root = Stack([h, c])\nh = Heading("Seed order")\nc = Compare([{name: "Kale", pick: true}, {name: "Leek", note: "Slow"}], ${rows})`;

it("draws a comparison with the picked option, its notes and for or against as text", async () => {
  const { element } = mount(around(compare('[{point: "Days", values: ["good: 55", "bad: 120"]}, {point: "Bed", values: ["any", null]}, null]')));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(rowTexts(table)).toEqual([["", "KaleMy pick", "LeekSlow"], ["Days", "55", "120"], ["Bed", "any", "–"]]);
  expect(getByRole(table, "img", { name: "For" })).toBeTruthy();
  expect(getByRole(table, "img", { name: "Against" })).toBeTruthy();
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("shows a dash for an option that is null", async () => {
  const { element } = mount(around('root = Compare([{name: "Kale"}, null], [{point: "Days", values: ["55", "120"]}])'));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(rowTexts(table)[0]).toEqual(["", "Kale", "–"]);
});

it.each([
  ["has no name", "{}", false],
  ["has a null name", "{name: null}", false],
  ["has a number as its name", "{name: 5}", true],
])("keeps the column of an option that %s and shows a dash for its name", async (_case, option, partial) => {
  const { element } = mount(around(`root = Compare([${option}, {name: "Leek"}], [{point: "Days", values: ["55", "120"]}])`));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(getAllByRole(table, "columnheader").map((head) => head.textContent)).toEqual(["", "–", "Leek"]);
  expect(getAllByRole(table, "cell").map((cell) => cell.textContent)).toEqual(["55", "120"]);
  expect(queryByText(element, PARTIAL) !== null).toBe(partial);
});

it.each([true, false])("never moves a value when a long Compare row loses a wrong one (live: %s)", async (live) => {
  const source = 'root = Stack([h, c])\nh = Heading("Seed order")\nc = Compare([{name: "Kale"}, {name: "Leek"}], [{point: "Days", values: [7, "120", "extra"]}])';
  const { element } = mount(around(source), live);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryAllByRole(element, "cell")).toEqual([]);
  expect(queryByText(element, PARTIAL) !== null).toBe(!live);
});

it("never shows a value below the wrong option while a row is written", async () => {
  const source = around(compare('[{point: "Days", values: ["55", "120"]}, {point: "Lost", values: [7, "shade"]}]'));
  const { element, setText, setRunning } = mount("", true);
  for (let end = 1; end <= source.length; end++) {
    setText(source.slice(0, end));
    await Promise.resolve();
    for (const row of queryAllByRole(element, "row").slice(1)) {
      expect(row.querySelectorAll('[role="cell"]')).toHaveLength(2);
      expect(row.textContent).not.toContain("Lost");
    }
  }
  setRunning(false);
  await waitFor(() => getByText(element, PARTIAL));
  expect(queryByRole(element, "table")).toBeNull();
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
});

it.each([
  ["a Compare row with one wrong value", compare('[{point: "Days", values: ["55", 120]}]'), "table"],
  ["a Table row with a cell too few", beside('bad = Table(["Crop", "Days"], [["Kale"]])'), "table"],
  ["a BarChart with one value too few", beside('bad = BarChart(["Kale", "Leek"], [4])'), "list"],
  ["a BarChart value that is no number", beside('bad = BarChart(["Kale"], ["many"])'), "list"],
  ["a BarChart range of three numbers", beside('bad = BarChart(["Kale"], [[1, 2, 3]])'), "list"],
])("leaves out %s, with one line", async (_name, source, role) => {
  const { element } = mount(around(source));
  await waitFor(() => getByText(element, PARTIAL));
  expect(queryByRole(element, role)).toBeNull();
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
});

it("draws the cells of a table, also the ones that the parser does not check", async () => {
  const { element } = mount(around('root = Table(["Crop", null], [["**Kale**", 55.125], null, ["Leek", {days: 1}], [true, null]], 0)'));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(rowTexts(table)).toEqual([["Crop", "–"], ["Kale", "55.13"], ["Leek", "–"], ["true", "–"]]);
  expect(table.querySelector("strong")!.textContent).toBe("Kale");
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("draws a wrong stat value as a dash and a wrong heading level as level 2", async () => {
  const { element } = mount(around('root = Stack([h, s])\nh = Heading("Seed order", 7)\ns = Stat("Trays", {a: 1})'));
  await waitFor(() => getByRole(element, "heading", { name: "Seed order", level: 2 }));
  expect(getByText(element, "–")).toBeTruthy();
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("gives each label and value of a bar chart as text, with ranges and one-number lists", async () => {
  const { element } = mount(around('root = BarChart(["Kale", "Leek", "Pea", null], [[9], [3, 12], 1234.5, null], "kg", 1, 20)'));
  const list = await waitFor(() => getByRole(element, "list"));
  expect(texts(getAllByRole(list, "listitem"))).toEqual(["Kale9 kg", "Leek3–12 kg", "Pea1,234.5 kg", "––"]);
  expect(getByText(element, "Limit: 20 kg")).toBeTruthy();
});

it.each([["$", "$9"], ["%", "9%"]])("puts the unit %s where it belongs", async (unit, shown) => {
  const { element } = mount(around(`root = BarChart(["Kale"], [9], "${unit}")`));
  await waitFor(() => getByText(element, shown));
});

it("shows a bar label at once and its bar when the value is there", async () => {
  const chart = (values: string) => `\`\`\`openui-lang\nroot = BarChart(["Kale", "Leek"], [${values}`;
  const { element, setText } = mount(chart("4"), true);
  await waitFor(() => getByText(element, "Leek"));
  expect(getAllByRole(element, "listitem")[1].querySelector("i")).toBeNull();
  const bar = getAllByRole(element, "listitem")[0].querySelector("i");
  setText(chart("4, 8"));
  expect(getAllByRole(element, "listitem")[1].querySelector("i")).toBeTruthy();
  expect(getAllByRole(element, "listitem")[0].querySelector("i")).toBe(bar);
});

/** The chart formats its numbers with this, so the fault is inside the component. */
const breakNumbers = () => vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(() => { throw new Error("no locale"); });

it("leaves out a component that throws, and draws the other parts with one line when finished", async () => {
  const broken = breakNumbers();
  const { element, setRunning } = mount(around(beside('bad = BarChart(["Kale"], [4])')), true);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryByRole(element, "list")).toBeNull();
  expect(queryByText(element, PARTIAL)).toBeNull();
  setRunning(false);
  await waitFor(() => getByText(element, PARTIAL));
  expectOrder(getByText(element, "Before."), getByRole(element, "heading"), getByText(element, "After."));
  broken.mockRestore();
});

it("shows only the fallback when the one component throws", async () => {
  const broken = breakNumbers();
  const { element } = mount(around('root = BarChart(["Kale"], [4])'));
  await waitFor(() => getByText(element, FALLBACK));
  expect(queryByText(element, PARTIAL)).toBeNull();
  broken.mockRestore();
});

it("draws the stored message with all 16 components", async () => {
  const { element } = mount(allComponentsMessage);
  const title = await waitFor(() => getByRole(element, "heading", { name: "Spring beds", level: 1 }));
  expect(queryByText(element, PARTIAL)).toBeNull();
  const words = (node: Node): string[] => node.nodeType === Node.TEXT_NODE ? [node.textContent!]
    : [...node.childNodes].flatMap(words);
  expect(words(element.querySelector(".drawn-block")!).filter(Boolean)).toEqual([
    "Spring beds",
    "Sow ", "kale", " first with ", "rows", " apart.",
    "On track",
    "Trays", "12", "of 20 ordered",
    "Water early", "Shade", " at noon",
    "Planting script", "sow --crop kale",
    "Crop", "Days", "Kale", "55", "Leek", "120",
    "Raised bed", "Warm", "Ground", "Drainage", "fast", "slow",
    "Kale", "55 days", "Leek", "90–120 days", "Limit: ", "100 days",
    "Compost", "30 kg / 50 kg",
    "Order seeds", "Done", "Mon", "From the co-op", "Sow", "Current", "Thin", "Next", "Net", "Failed",
    "Why these crops", "Both take frost.",
  ]);
  expect(title.tagName).toBe("H1");
  expect(element.querySelector("hr")).toBeTruthy();
  expect(element.querySelector("pre code")!.textContent).toBe("sow --crop kale");
  expect(getAllByRole(element, "list")).toHaveLength(3);
  expect(getAllByRole(element, "table")).toHaveLength(2);
  expect(getByRole(element, "meter", { name: "Compost" }).getAttribute("aria-valuetext")).toBe("30 kg / 50 kg");
  expect(element.querySelector('[aria-current="step"]')!.textContent).toContain("Sow");
  expect(element.querySelector("details")!.open).toBe(false);
});

const hostile = '<img src=x onerror=alert(1)> [go](javascript:alert(1))';

it("shows markup and a javascript link in each text prop as text", async () => {
  const h = JSON.stringify(hostile);
  const { element } = mount(around(`root = Stack([Heading(${h}), Text(${h}), List([${h}]), Badge(${h}), Code(${h}, ${h}), Stat(${h}, ${h}, ${h}), Table([${h}], [[${h}]]), Compare([{name: ${h}, note: ${h}}], [{point: ${h}, values: [${h}]}]), BarChart([${h}], [1], ${h}), Meter(${h}, 1, 2, ${h}), Timeline([{title: ${h}, detail: ${h}, time: ${h}}]), Panel([Details([Text("x")], ${h})], ${h})])`));
  await waitFor(() => getAllByRole(element, "table"));
  expect(element.querySelector("img, a, script, [onerror]")).toBeNull();
  // Heading, Text, List, Badge, Code, three of Stat, two of Table, four of Compare, a chart label, a meter label,
  // three of Timeline, and the titles of Panel and Details.
  const words = (node: Node): string[] => node.nodeType === Node.TEXT_NODE ? [node.textContent!]
    : [...node.childNodes].flatMap(words);
  expect(words(element.querySelector(".drawn-block")!).filter((word) => word === hostile)).toHaveLength(21);
  expect(element.querySelector(".g-bars")!.textContent).toContain(hostile);
  expect(queryByText(element, PARTIAL)).toBeNull();
});

const grown = (lines: string[]) => `Intro.\n\n\`\`\`openui-lang\nroot = Stack([late, h, a, a, d, last])\n${lines.join("\n")}\n`;
const finishedLines = [
  'h = Heading("Seed order")',
  'a = Text("Twice.")',
  'why = Text("Frost.")',
  'd = Details([why], "Why")',
];

it("keeps each finished part, also a name used twice, and an opened Details when more text arrives", async () => {
  const { element, setText, setRunning } = mount(grown(finishedLines), true);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  const heading = getByRole(element, "heading", { name: "Seed order" });
  const [first, second] = [...element.querySelectorAll("p")].filter((node) => node.textContent === "Twice.");
  const details = element.querySelector("details")!;
  getByText(element, "Why").click();
  await waitFor(() => expect(details.open).toBe(true));
  const intro = getByText(element, "Intro.");

  // A part that comes before the others in the drawing is written last.
  setText(grown([...finishedLines, 'late = Text("Late part.")']));
  setText(`${grown([...finishedLines, 'late = Text("Late part.")', 'last = Text("End.")'])}\`\`\`\n\nOutro.`);
  setRunning(false);
  await waitFor(() => getByText(element, "Late part."));
  expectOrder(getByText(element, "Late part."), heading, first, second, details, getByText(element, "End."), getByText(element, "Outro."));
  for (const node of [intro, heading, first, second, details]) expect(node.isConnected).toBe(true);
  expect(details.open).toBe(true);
});

it("keeps the drawing of a message at the first growth of its text", async () => {
  const start = around(draws);
  const { element, setText } = mount(start);
  const heading = await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  setText(`${start} And more.`);
  expect(getByRole(element, "heading", { name: "Seed order" })).toBe(heading);
});

it("opens the Details again that was open when the same message is mounted again", async () => {
  const disclosures = new Map<string, boolean>();
  const text = around('root = Stack([d])\nd = Details([why], "Why")\nwhy = Text("Frost.")');
  const show = () => {
    dispose = render(() => <MessageBody class="answer" text={text} drawing={{ live: false, disclosures }} />, document.body);
  };
  show();
  await waitFor(() => getByText(document.body, "Why"));
  getByText(document.body, "Why").click();
  await waitFor(() => expect(disclosures.size).toBe(1));
  dispose!();
  document.body.replaceChildren();
  show();
  await waitFor(() => expect(document.querySelector("details")!.open).toBe(true));
});

it("draws the text parts with the function of the caller, and follows the text", async () => {
  const [text, setText] = createSignal(`Hello.\n\n${fence(draws)}\n\nBye`);
  dispose = render(() => <MessageBody class="answer" text={text()} drawing={{ live: false }}
    renderText={(part) => <blockquote>{part().trim().toUpperCase()}</blockquote>} />, document.body);
  const heading = await waitFor(() => getByRole(document.body, "heading", { name: "Seed order" }));
  expectOrder(getByText(document.body, "HELLO."), heading, getByText(document.body, "BYE"));
  setText(`${text()} now.`);
  expect(getByText(document.body, "BYE NOW.")).toBeTruthy();
  expect(getByRole(document.body, "heading", { name: "Seed order" })).toBe(heading);
});

it.each([
  ["in a list", "- item\n\n  ```openui-lang\n  root = Heading(\"x\")\n  ```"],
  ["in a quote", "> ```openui-lang\n> root = Heading(\"x\")\n> ```"],
  ["with another language", "```openui\nroot = Heading(\"x\")\n```"],
])("keeps a fence %s as a code block", (_name, source) => {
  const { element } = mount(source);
  expect(element.querySelector("pre code")!.textContent).toContain("root = Heading");
  expect(queryByRole(element, "heading")).toBeNull();
});

it("draws more than one block, with a reference link that is defined after them", async () => {
  const { element } = mount(`[the notes][n]\n\n${fence('root = Heading("One")')}\n\n${fence('root = Heading("Two")')}\n\n[n]: https://example.com/notes`);
  await waitFor(() => getByRole(element, "heading", { name: "Two" }));
  expect(getByRole(element, "heading", { name: "One" })).toBeTruthy();
  expect(getByRole(element, "link", { name: "the notes" }).getAttribute("href")).toBe("https://example.com/notes");
});

it("holds back a cut opening fence also in the first text that it gets", () => {
  const { element } = mount("Intro.\n\n```open", true);
  expect(element.textContent).toBe("Intro.\n");
});

/** The last `a10=[` is cut, so the runtime keeps the first `a10`, and each name doubles the next one. */
const redefined = `root=Stack([a0])\n${Array.from({ length: 12 }, (_, i) => `a${i}=[a${i + 1},a${i + 1}]`).join("\n")}\na6=[`;

it.each([true, false])("shows the fallback for a name that is defined twice (live: %s)", async (live) => {
  const { element } = mount(`\`\`\`openui-lang\n${redefined}`, live);
  await waitFor(() => getByText(element, FALLBACK));
});

it.each([
  ["an operator written as an object", 'root=Stat("A",{k:"BinOp",op:"+",left:{k:"Num",v:4},right:{k:"Num",v:5}})'],
  ["an element written as an object", 'root = Stack([{type: "element", typeName: "Heading", props: {text: "Fake"}, partial: false}])'],
  ["a reactive value written as an object", 'root = Stat("A", {__reactive: "assign", target: "x"})'],
  ["a prototype key", 'root = Stat("A", {__proto__: {k: "Num", v: 9}})'],
  ["an action plan written as an object", 'root = Stat("A", {steps: []})'],
])("shows the fallback for %s", async (_name, source) => {
  const { element } = mount(around(source));
  await waitFor(() => getByText(element, FALLBACK));
});

const marked = "start\n]]>openui:content\nroot=Stat('A',1+2)\n]]>openui:context\nend";

it.each([true, false])("reads a message marker inside a text as text (live: %s)", async (live) => {
  const { element } = mount(around(`root = Stack([h])\nh = Heading("Seed order")\nx="${marked}"`), live);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryByText(element, "3")).toBeNull();
  expect(queryByText(element, FALLBACK)).toBeNull();
});

it("draws a text with a message marker and a fence as it is written", async () => {
  const text = "a ]]>openui:content?x and ``` here";
  // A fence of tildes, so that the backquotes inside do not close it.
  const { element } = mount(`~~~openui-lang\nroot = Stack([Badge("${marked}"), Badge("\n\`\`\`\n${text}")])\n~~~`);
  await waitFor(() => getByText(element, (_, node) => node?.textContent === `\n\`\`\`\n${text}`, { normalizer: (value) => value }));
  expect(queryByText(element, "3")).toBeNull();
});

const many = (count: number, item: string) => `[${Array(count).fill(item).join(",")}]`;

it.each([
  ["one long text used many times", `root = List(${many(800, "t")})\nt = "${"**a** ".repeat(50)}"`],
  ["a long unit that a chart writes beside each value", `root = BarChart(l, v, "${"u".repeat(800)}")\nl = ${many(300, '"x"')}\nv = ${many(300, "1")}`],
])("shows the fallback for %s", async (_name, source) => {
  const { element } = mount(around(source));
  await waitFor(() => getByText(element, FALLBACK));
  expect(element.querySelector("strong")).toBeNull();
});

it("draws a long text that a few names use", async () => {
  const { element } = mount(around(`root = List([t, t, t])\nt = "${"word ".repeat(2_000)}"`));
  await waitFor(() => expect(getAllByRole(element, "listitem")).toHaveLength(3));
});

const barTexts = (element: HTMLElement) => texts(getAllByRole(element, "listitem"));

it.each([
  ["a name that is not defined yet", "[later, 20]", ""],
  ["a name that stands for another one", "[a, 20]", "a = later"],
  ["a name for nothing", "[a, 20]", "a = null"],
  ["an unknown component", "[Sprout(), 20]", ""],
  ["a component that cannot draw", "[Heading(1), 20]", ""],
])("keeps each bar below its label for %s", async (_name, values, names) => {
  const { element } = mount(`\`\`\`openui-lang\nroot = BarChart(["Kale", "Leek"], ${values})\n${names}\n`, true);
  await waitFor(() => expect(barTexts(element)).toEqual(["Kale–", "Leek20"]));
});

it("draws a line below a finished chart with an undefined value, which stays at its place", async () => {
  const { element } = mount(around('root = BarChart(["Kale", "Leek"], [later, 20])'));
  await waitFor(() => getByText(element, PARTIAL));
  expect(barTexts(element)).toEqual(["Kale–", "Leek20"]);
});

it("keeps each cell below its column when a column and a cell are an undefined name", async () => {
  const { element } = mount(around('root = Table(["A", "B", missing], [[missing, 20, 30]])'));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(rowTexts(table)).toEqual([["A", "B", "–"], ["–", "20", "30"]]);
  expect(getByText(element, PARTIAL)).toBeTruthy();
});

it.each([
  ["a Compare that loses an option and a value", 'root = Stack([h, c])\nh = Heading("Seed order")\nc = Compare([{name: "X"}, {name: "Y"}, 5], [{point: "Days", values: [7, "y", "z"]}])'],
  ["a Table that loses a column and a cell", beside('bad = Table(["A", 5, "C"], [["x", "y"]])')],
  ["a Compare in a Panel that loses an option and a value", 'root = Stack([h, Panel([Compare([{name: "X"}, 5], [{point: "Days", values: [7, "y"]}])])])\nh = Heading("Seed order")'],
  ["a BarChart that loses a label and has a value too many", beside('bad = BarChart(["A", 5], [1, 2])')],
])("never shows a value at the wrong place for %s", async (_name, source) => {
  const { element, setRunning } = mount(around(source), true);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryByText(element, /^(y|z|[12])$/)).toBeNull();
  setRunning(false);
  await waitFor(() => getByText(element, PARTIAL));
  expect(queryByRole(element, "table")).toBeNull();
  expect(queryByRole(element, "list")).toBeNull();
});

it.each([
  ["a minus sign", 's=Stat("temp",-', "5)"],
  ["a decimal point", 's=Stat("temp",5.', "5)"],
  ["an exponent", 's=Stat("temp",5e', "2)"],
  ["an exponent sign", 's=Stat("temp",5e+', "2)"],
  ["the first slash of a comment", 's=Stat("temp",5)\n/', "/ done"],
  ["a minus sign in a list", 's=BarChart(["a"],[-', "5])"],
])("keeps the finished parts while a live reply is at %s", async (_name, half, rest) => {
  const written = `\`\`\`openui-lang\nroot=Stack([d, s])\nd=Details([w], "Why")\nw=Text("Frost.")\n${half}`;
  const { element, setText } = mount(written.slice(0, -half.length), true);
  await waitFor(() => getByText(element, "Why"));
  const details = element.querySelector("details")!;
  setText(written);
  expect(element.querySelector("details")).toBe(details);
  expect(queryByText(element, FALLBACK)).toBeNull();
  setText(written + rest);
  expect(element.querySelector("details")).toBe(details);
  expect(queryByText(element, FALLBACK)).toBeNull();
});

it.each(["5.", "-", "5e"])("leaves out a number that a finished reply cuts at %s", async (number) => {
  const { element } = mount(`\`\`\`openui-lang\nroot = Stack([h, s])\nh = Heading("Seed order")\ns = Stat("temp", ${number}`);
  await waitFor(() => getByText(element, PARTIAL));
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
});

it.each(["x=", "x", "x = "])("draws a line for the last line %j of a closed fence", async (line) => {
  const { element } = mount(around(`root=Heading("OK")\n${line}`));
  await waitFor(() => getByText(element, PARTIAL));
  expect(getByRole(element, "heading", { name: "OK" })).toBeTruthy();
});

const chain = `root = Stack([${Array(5_000).fill("a").join(",")},h])\nh = Heading("Seed order")\na = x0\n${Array.from({ length: 900 }, (_, i) => `x${i} = x${i + 1}`).join("\n")}\nx900 = {a: missing}`;

it("shows the fallback for many uses of a long chain of names", async () => {
  const { element } = mount(around(chain));
  await waitFor(() => getByText(element, FALLBACK), { timeout: 10_000 });
}, 20_000);

it.each([true, false])("never moves a value when a Compare has a second name (live: %s)", async (live) => {
  const source = 'root = Stack([h, a])\nh = Heading("Seed order")\na = b\nb = Compare([{}, {name: "Yew"}], [{point: "P", values: ["x", 1]}])';
  const { element } = mount(around(source), live);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(queryByText(element, "x")).toBeNull();
});

it("shows the fallback for an @ function that stands alone", async () => {
  const { element } = mount(around('root = Heading("OK")\n@Round(1)'));
  await waitFor(() => getByText(element, FALLBACK));
});

it("leaves out of the drawing the same components that the plain text leaves out", async () => {
  const source = fence('root = Stack([kept, chart, table])\nkept = Text("Kept words")\nchart = BarChart(["Kale", "Leek"], [5])\ntable = Table(["Crop", "Days"], [["Chard"]])');
  const { element } = mount(source);
  await waitFor(() => getByText(element, "A part of this visual could not be drawn."));
  expect(getByText(element, "Kept words")).toBeTruthy();
  expect(element.textContent).not.toMatch(/Kale|Leek|Chard|Crop/);
  expect(plainText(source)).toBe("Kept words\n\nA part of this visual could not be drawn.");
});
