// @vitest-environment jsdom
import { getAllByRole, getAllByTitle, getByRole, getByText, getByTitle, queryAllByRole, queryByRole, queryByText, queryByTitle, waitFor } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { MessageBody } from "./MessageBody";
import { plainText } from "@mage/shared/plain-text";
import { allComponentsMessage } from "../../../../../packages/shared/src/testing/all-components.fixture";
import { buttonMessage } from "../../../../../packages/shared/src/testing/button.fixture";
import { controlsMessage } from "../../../../../packages/shared/src/testing/controls.fixture";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const fence = (source: string) => "```openui-lang\n" + source + "\n```";

function mount(initial: string, live = false, controls = true) {
  const [text, setText] = createSignal(initial);
  const [running, setRunning] = createSignal(live);
  dispose = render(() => <MessageBody class="answer" text={text()} options={{ copyCode: true }}
    drawing={{ live: running(), controls }} />, document.body);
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
  ["a query", `${draws}\nrows = Query("list_trays", {}, [])`],
  ["a mutation", `${draws}\nsave = Mutation("save_tray", {})`],
  ["a tool call in a prop", 'root = Stack([Stat("Trays", Query("list_trays"))])'],
  ["an action", 'root = Stack([Heading("Order"), Action([@ToAssistant("go")])])'],
  ["a plain action", `${draws}\nbuy = Action([])`],
  ["a field of a name", `${draws}\nx = h.text`],
  ["an index of a name", `${draws}\nx = h[0]`],
  ['@Each', `${draws}\nx = @Each([1], "v", v)`],
  ['@Sort', `${draws}\nx = @Sort([2, 1])`],
  ['@Filter', `${draws}\nx = @Filter([1], "v", "==", 1)`],
  ['@First', `${draws}\nx = @First([1])`],
  ['@Last', `${draws}\nx = @Last([1])`],
  ['@Set', `${draws}\nx = @Set($a, 1)`],
  ['@Reset', `${draws}\nx = @Reset($a)`],
  ['@OpenUrl', `${draws}\nx = @OpenUrl("https://example.com")`],
  ['@Run', `${draws}\nx = @Run(save)`],
  ['@Sprout', `${draws}\nx = @Sprout(1)`],
  ["a computed start value", `$a = true\n$b = $a ? 54 : 0\n${draws}`],
  ["a start value that is a list", `$a = [1]\n${draws}`],
  ["a computed option value", 'root = Stack([Choice([{value: "a" + "b", label: "A"}], $pick)])'],
  ["a computed tab value through a name", `root = Stack([Tabs(items, $t)])\nitems = [{value: v, label: "A"}]\nv = $t`],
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

it("says My pick for a picked option with an empty note", async () => {
  const { element } = mount(around('root = Compare([{name: "Kale", pick: true, note: ""}], [{point: "Days", values: ["55"]}])'));
  const table = await waitFor(() => getByRole(element, "table"));
  expect(rowTexts(table)[0]).toEqual(["", "KaleMy pick"]);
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
    "Raised bed", "My pick · Warm", "Ground", "Drainage", "fast", "slow",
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
  const { element } = mount(around(`root = Stack([Heading(${h}), Text(${h}), List([${h}]), Badge(${h}), Code(${h}, ${h}), Stat(${h}, ${h}, ${h}), Table([${h}], [[${h}]]), Compare([{name: ${h}, note: ${h}}], [{point: ${h}, values: [${h}]}]), BarChart([${h}], [1], ${h}), Meter(${h}, 1, 2, ${h}), Timeline([{title: ${h}, detail: ${h}, time: ${h}}]), Panel([Details([Text("x")], ${h})], ${h}), LineChart([${h}], [{name: ${h}, values: [1]}], ${h}), Flow([{id: "a", label: ${h}, detail: ${h}}], [{from: "a", to: "a", label: ${h}}]), Diagram(${h})])`));
  await waitFor(() => getAllByRole(element, "table"));
  // The wrong Diagram is left out after the libraries load.
  await waitFor(() => getByText(element, PARTIAL), { timeout: 5_000 });
  expect(element.querySelector("img, a, script, [onerror]")).toBeNull();
  // Heading, Text, List, Badge, Code, three of Stat, two of Table, four of Compare, a chart label, a meter label,
  // three of Timeline, and the titles of Panel and Details. Four of LineChart: its label and three of its name.
  // Five of Flow: its label three times, its detail and its link label. The wrong Diagram is left out.
  const words = (node: Node): string[] => node.nodeType === Node.TEXT_NODE ? [node.textContent!]
    : [...node.childNodes].flatMap(words);
  expect(words(element.querySelector(".drawn-block")!).filter((word) => word === hostile)).toHaveLength(30);
  expect(element.querySelector(".g-bars")!.textContent).toContain(hostile);
  expect(items(element)).toContain(`${hostile} (${hostile}): ${hostile} 1`);
  expect(items(element)).toContain(`${hostile} to ${hostile}: ${hostile}`);
  await waitFor(() => getByText(element, PARTIAL), { timeout: 5_000 });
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

/** The text of each item of a list, as a screen reader gets it. */
const items = (element: HTMLElement) => queryAllByRole(element, "listitem").map((item) => item.textContent);
/** The shape of each line, on a field of 100 by 100 with its start at the top left. */
const lines = (element: HTMLElement) => [...element.querySelectorAll(".g-series path")].map((path) => path.getAttribute("d"));
const axis = (element: HTMLElement) => [...element.querySelectorAll(".g-axis span")].map((value) => value.textContent);

it("gives each line of a LineChart as text, and hides its drawing from a screen reader", async () => {
  const { element } = mount(around('root = LineChart(["Mon", "Tue"], [{name: "Kale", values: [9, 18]}, {name: "Leek", values: [0, null]}], "kg")'));
  await waitFor(() => getByRole(element, "list"));
  expect(items(element)).toEqual(["Kale (kg): Mon 9, Tue 18", "Leek (kg): Mon 0, Tue –"]);
  expect(element.querySelector(".g-line-drawing")?.getAttribute("aria-hidden")).toBe("true");
  expect(axis(element)).toEqual(["18 kg", "9 kg", "0 kg"]);
});

it.each<[string, string, string[], string[]]>([
  ["negative values, from the lowest one", '["a", "b"], [{name: "N", values: [-10, 30]}]', ["30", "10", "-10"], ["M0,100L100,0"]],
  ["values below 1", '["a", "b"], [{name: "N", values: [0.2, 0.4]}]', ["0.4", "0.2", "0"], ["M0,50L100,0"]],
  ["a gap, with a dot for a value without a neighbor", '["a", "b", "c", "d"], [{name: "N", values: [2, null, 1, 2]}]', ["2", "1", "0"],
    ["M0,0h0", "M66.67,50L100,0"]],
  ["one label only", '["a"], [{name: "N", values: [5]}]', ["5", "2.5", "0"], ["M50,0h0"]],
  ["only zeros", '["a", "b"], [{name: "N", values: [0, 0]}]', ["1", "0.5", "0"], ["M0,100L100,100"]],
])("draws a LineChart with %s", async (_name, source, values, shapes) => {
  const { element } = mount(around(`root = LineChart(${source})`));
  await waitFor(() => getByRole(element, "list"));
  expect(axis(element)).toEqual(values);
  expect(lines(element)).toEqual(shapes);
});

const badLines: [string, string][] = [
  ["no series", 'LineChart(["a"], [])'],
  ["five series", `LineChart(["a"], [${Array(5).fill('{name: "N", values: [1]}').join()}])`],
  ["a series that is null", 'LineChart(["a"], [null])'],
  ["a second series without values", 'LineChart(["a"], [{name: "N", values: [1]}, {name: "M"}])'],
  ["a second series without a name", 'LineChart(["a"], [{name: "N", values: [1]}, {values: [2]}])'],
  ["a series with too few values", 'LineChart(["a", "b"], [{name: "N", values: [1]}])'],
  ["a series with too many values", 'LineChart(["a"], [{name: "N", values: [1, 2]}])'],
  ["a value that the parser leaves out", 'LineChart(["a", "b"], [{name: "N", values: [1, "bad", 2]}])'],
  ["a label that the parser leaves out", 'LineChart(["a", 2, "b"], [{name: "N", values: [1, 2]}])'],
];

it.each(badLines)("shows the fallback for a LineChart with %s, and keeps the part beside it", async (_name, source) => {
  const alone = mount(around(`root = ${source}`));
  await waitFor(() => getByText(alone.element, FALLBACK));
  dispose?.();
  document.body.replaceChildren();
  const { element } = mount(around(beside(`bad = ${source}`)));
  await waitFor(() => getByText(element, PARTIAL));
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
  expect(element.querySelector(".g-line-drawing")).toBeNull();
});

it.each([true, false])("never moves a value of a LineChart to another label (live: %s)", async (live) => {
  const source = around(beside('bad = LineChart(["Mon", "Tue"], [{name: "Kale", values: [1, "bad", 2]}])'));
  const { element } = mount(source, live);
  await waitFor(() => getByRole(element, "heading"));
  expect(element.textContent).not.toMatch(/Tue 2/);
  expect(lines(element)).toEqual([]);
});

it("grows a LineChart while it is written, and shows the values that are there", async () => {
  const head = 'Plan.\n\n```openui-lang\nroot = LineChart(["a", "b"], [{name: "N", values: [4';
  const { element, setText } = mount(head, true);
  await waitFor(() => expect(items(element)).toEqual(["N: a 4, b –"]));
  setText(`${head}, 2]}])`);
  await waitFor(() => expect(items(element)).toEqual(["N: a 4, b 2"]));
});

it("keeps the names of the lines inside the chart when all lines end at the bottom", async () => {
  const series = ["A", "B", "C", "D"].map((name) => `{name: "${name}", values: [5, 0]}`).join();
  const { element } = mount(around(`root = LineChart(["a", "b"], [${series}])`));
  await waitFor(() => getByText(element, "A: a 5, b 0"));
  expect([...element.querySelectorAll<HTMLElement>(".g-ends .g-name")].map((name) => name.style.marginTop))
    .toEqual(["132px", "148px", "164px", "180px"]);
});

const route = 'Flow([{id: "w", label: "Test widget", detail: "Customer writes here"}, {id: "z", label: "Zendesk", main: true}], [{from: "w", to: "z", label: "message"}, {from: "z", to: "w", back: true}])';
const parts = (element: HTMLElement) => [...element.querySelectorAll(".g-node")].map((node) => node.textContent);

it("gives the parts of a Flow as text in the order of the source, and its links as a list", async () => {
  const { element } = mount(around(`root = ${route}`));
  await waitFor(() => getByRole(element, "list"));
  expect(parts(element)).toEqual(["Test widgetCustomer writes here", "Zendesk"]);
  expect(items(element)).toEqual(["Test widget to Zendesk: message", "Zendesk to Test widget"]);
  expect(element.querySelector(".g-flow svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(element.querySelector(".g-link-label")?.getAttribute("aria-hidden")).toBe("true");
});

it("shows no part of a Flow before its block is complete, and then keeps each part in place", async () => {
  const head = `The route.\n\n\`\`\`openui-lang\nroot = Stack([h, f])\nh = Heading("Seed order")\nf = ${route}\n`;
  const { element, setText, setRunning } = mount("", true);
  for (let end = 1; end <= head.length; end++) {
    setText(head.slice(0, end));
    await Promise.resolve();
    expect(parts(element), head.slice(0, end)).toEqual([]);
  }
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(getByText(element, "Drawing…")).toBeTruthy();
  expect(queryByText(element, FALLBACK)).toBeNull();

  setText(`${head}\`\`\`\n`);
  await waitFor(() => expect(parts(element)).toHaveLength(2));
  const drawn = [...element.querySelectorAll(".g-node")];
  setText(`${head}\`\`\`\n\nMore words follow.`);
  await waitFor(() => getByText(element, "More words follow."));
  setRunning(false);
  expect([...element.querySelectorAll(".g-node")]).toEqual(drawn);
  expect(drawn.every((node) => node.isConnected)).toBe(true);
});

it("draws the Flow of a finished reply that has no closing fence", async () => {
  const { element } = mount(`The route.\n\n\`\`\`openui-lang\nroot = ${route}\n`);
  await waitFor(() => expect(parts(element)).toHaveLength(2));
});

const badFlows: [string, string][] = [
  ["no part", "Flow([], [])"],
  ["two parts with one ID", 'Flow([{id: "a", label: "A"}, {id: "a", label: "B"}], [])'],
  ["a link to a part that does not exist", 'Flow([{id: "a", label: "A"}], [{from: "a", to: "b"}])'],
  ["a link that is null", 'Flow([{id: "a", label: "A"}], [null])'],
  ["a link that the parser leaves out", 'Flow([{id: "a", label: "A"}], [{from: "a"}])'],
  ["a link without a start", 'Flow([{id: "a", label: "A"}], [{to: "a"}])'],
  ["a label over 200 characters", `Flow([{id: "a", label: "${"x".repeat(201)}"}], [])`],
  ["a detail over 200 characters", `Flow([{id: "a", label: "A", detail: "${"x".repeat(201)}"}], [])`],
  ["a link label over 200 characters", `Flow([{id: "a", label: "A"}], [{from: "a", to: "a", label: "${"x".repeat(201)}"}])`],
  ["more than 100 parts", `Flow([${Array.from({ length: 101 }, (_, i) => `{id: "p${i}", label: "P"}`).join()}], [])`],
  ["more than 200 links", `Flow([{id: "a", label: "A"}], [${Array(201).fill('{from: "a", to: "a"}').join()}])`],
];

it.each(badFlows)("shows the fallback for a Flow with %s, and keeps the part beside it", async (_name, source) => {
  const alone = mount(around(`root = ${source}`));
  await waitFor(() => getByText(alone.element, FALLBACK));
  dispose?.();
  document.body.replaceChildren();
  const { element } = mount(around(beside(`bad = ${source}`)));
  await waitFor(() => getByText(element, PARTIAL));
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
  expect(parts(element)).toEqual([]);
});

it("draws a Flow of 100 parts and 200 links in less than one second", async () => {
  const nodes = Array.from({ length: 100 }, (_, i) => `{id: "p${i}", label: "Part ${i}"}`).join();
  const links = Array.from({ length: 200 }, (_, i) => `{from: "p${i % 100}", to: "p${(i * 7 + 1) % 100}", label: "l"}`).join();
  const start = performance.now();
  const { element } = mount(around(`root = Flow([${nodes}], [${links}])`));
  await waitFor(() => expect(parts(element)).toHaveLength(100));
  expect(performance.now() - start).toBeLessThan(1_000);
});

const drawing = (element: HTMLElement) => element.querySelector(".g-diagram");
const SEQUENCE = "sequenceDiagram\\n participant A as Shop\\n participant B as Kitchen\\n A->>B: order\\n Note over A,B: paid\\n alt ready\\n B-->>A: meal\\n else late\\n B-->>A: sorry\\n end";

it.each([
  ["sequence", SEQUENCE, "Sequence diagram", ["Shop", "Kitchen", "order", "paid", "meal"]],
  ["state", "stateDiagram-v2\\n [*] --> Open\\n Open --> Closed: close", "State diagram", ["Open", "Closed", "close"]],
])("draws a %s diagram, hidden from a screen reader, with its source as text", async (_name, source, label, texts) => {
  const { element } = mount(around(`root = Diagram("${source}")`));
  await waitFor(() => expect(drawing(element)?.querySelector("svg")).toBeTruthy(), { timeout: 5_000 });
  const svg = drawing(element)!.querySelector("svg")!;
  for (const text of texts) expect(svg.textContent).toContain(text);
  expect(svg.closest('[aria-hidden="true"]')).toBeTruthy();
  const spoken = element.querySelector(".g-diagram-text")!;
  expect(spoken.closest('[aria-hidden="true"]')).toBeNull();
  expect(spoken.textContent).toContain(label);
  expect(spoken.textContent).toContain(source.replaceAll("\\n", "\n"));
});

it("gives each drawing of one message its own ID", async () => {
  const source = around(`root = Diagram("${SEQUENCE}")`);
  const { element } = mount(`${source}\n\n${source}`);
  await waitFor(() => expect(element.querySelectorAll(".g-diagram svg")).toHaveLength(2), { timeout: 5_000 });
  const [first, second] = [...element.querySelectorAll(".g-diagram svg")].map((svg) => svg.id);
  expect(first).toBeTruthy();
  expect(second).not.toBe(first);
});

it.each([
  ["wrong source", "sequenceDiagram\\n A->>"],
  ["a flowchart", "flowchart LR\\n a-->b"],
  ["no diagram type", "nonsense"],
  ["no source", ""],
])("shows the fallback for a Diagram with %s, and keeps the part beside it", async (_name, source) => {
  const alone = mount(around(`root = Diagram("${source}")`));
  await waitFor(() => getByText(alone.element, FALLBACK), { timeout: 5_000 });
  expect(drawing(alone.element)).toBeNull();
  dispose?.();
  document.body.replaceChildren();
  const { element } = mount(around(beside(`bad = Diagram("${source}")`)));
  await waitFor(() => getByText(element, PARTIAL), { timeout: 5_000 });
  expect(getByRole(element, "heading", { name: "Seed order" })).toBeTruthy();
  expect(drawing(element)).toBeNull();
});

it("reads no half Diagram while it is written", async () => {
  const errors = vi.spyOn(console, "error");
  const head = 'Plan.\n\n```openui-lang\nroot = Stack([h, d])\nh = Heading("Seed order")\nd = Diagram("sequenceDiagram\\n A->>';
  const { element, setText } = mount(head, true);
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(getByText(element, "Drawing…")).toBeTruthy();
  expect(queryByText(element, FALLBACK)).toBeNull();
  setText(`${head}B: hi")\n\`\`\`\n`);
  await waitFor(() => expect(drawing(element)?.querySelector("svg")).toBeTruthy(), { timeout: 5_000 });
  // jsdom has no canvas, and says so when Mermaid asks for one.
  expect(errors.mock.calls.filter(([first]) => !String(first).includes("HTMLCanvasElement"))).toEqual([]);
  errors.mockRestore();
});

it("puts no link, image, script or handler of a Diagram source into the page, and asks for nothing", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const sources = [
    'sequenceDiagram\\n participant A\\n A->>A: <img src=https://example.test/i.png onerror=alert(1)><b>bold</b>\\n link A: Docs @ https://example.test/docs\\n links A: {\\"Run\\": \\"javascript:alert(1)\\"}',
    'stateDiagram-v2\\n [*] --> Idle\\n Idle --> Run: <script>alert(1)</script>\\n click Idle href \\"https://example.test\\"\\n click Run href \\"javascript:alert(1)\\"\\n classDef x fill:url(https://example.test/f)\\n class Run x',
    '%%{init: {\\"securityLevel\\": \\"loose\\", \\"themeCSS\\": \\"rect{fill:url(https://example.test/c)}\\"}}%%\\nstateDiagram-v2\\n [*] --> Idle\\n click Idle href \\"javascript:alert(1)\\"',
  ];
  const { element } = mount(around(`root = Stack([${sources.map((source) => `Diagram("${source}")`).join()}])`));
  await waitFor(() => expect(element.querySelectorAll(".g-diagram svg")).toHaveLength(3), { timeout: 5_000 });
  const drawings = [...element.querySelectorAll(".g-diagram")];
  expect(drawings.flatMap((node) => [...node.querySelectorAll("a, img, image, script, style, foreignObject")])).toEqual([]);
  const attributes = drawings.flatMap((node) => [...node.querySelectorAll("*")].flatMap((child) => [...child.attributes]));
  expect(attributes.filter((attribute) => /^on|href/.test(attribute.name) || /javascript:|example\.test/.test(attribute.value))).toEqual([]);
  // The text of a removed link stays.
  expect(drawings[1].textContent).toContain("Idle");
  expect(request).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it("keeps a very small value in the text for screen readers", async () => {
  const { element } = mount(around('root = LineChart(["a", "b"], [{name: "N", values: [0.001, 0.025]}])'));
  await waitFor(() => expect(items(element)).toEqual(["N: a 0.001, b 0.025"]));
  expect(axis(element)).toEqual(["0.025", "0.0125", "0"]);
});

it("draws computed values with the same result as their source", async () => {
  const text = (name: string, source: string) => `${name} = Text("${name}: " + ${source})`;
  const { element } = mount(around([
    "root = Stack([a, b, c, d, e, f, g])", "$n = -2", "$on = true", 'say = "a \\"quote\\""',
    text("a", "(1 + 2 * 3)"), text("b", "((1 + 2) * 3 - 10 % 4)"), text("c", "(-$n + 5 - -1)"),
    text("d", '($on ? $n > 0 ? "high" : "low" : "off")'), text("e", "say"),
    text("f", '(!$on || $n <= -2 && 4 / 2 != 3 ? "yes" : "no")'),
    text("g", "@Round(@Sum([1.25, 2]) + @Avg([2, 4]) + @Min([1, 2]) + @Max([1, 2]) + @Count([1, 2]) + @Abs(-1) + @Floor(1.5) + @Ceil(1.5), 1)"),
  ].join("\n")));
  await waitFor(() => getByText(element, "a: 7"));
  for (const line of ["b: 7", "c: 8", "d: low", 'e: a "quote"', "f: yes", "g: 15.3"]) getByText(element, line);
});

it.each([
  ["a text that doubles itself through names", `root = Text(a20)\na0 = "0123456789"\n${Array.from({ length: 20 }, (_, i) => `a${i + 1} = a${i} + a${i}`).join("\n")}`],
  ["a text that grows through an Input variable", `root = Stack([i, l])\ni = Input("Note", $note)\nl = List([${Array(101).fill("$note").join(",")}])`],
  ["a condition with a large hidden side", `root = Text(true ? "x" : big)\nbig = t + t\nt = "${"y".repeat(20_000)}" + u\nu = "${"z".repeat(5_000)}" + v + v + v\nv = "${"w".repeat(6_000)}" + w + w + w\nw = "${"q".repeat(3_000)}"`],
  ["a long option inside a condition, with many uses", `root = Stack([c, l])\nc = Tabs(true ? [{value: "${"v".repeat(2_200)}", label: "A"}] : [], $t)\nl = List([${Array(100).fill("$t").join(",")}])`],
  ["a list of numbers that becomes a text", `root = Text("got: " + [${Array(9_000).fill("n").join(",")}])\nn = -1.7976931348623157e308`],
  ["a long text behind many conditions", `root = Stack([${Array(900).fill("c").join(",")}])\nc = true ? t : null\nt = Text("${"y".repeat(36_000)}")`],
])("shows the fallback for %s, and still reacts", async (_name, source) => {
  for (const live of [true, false]) {
    const { element, setText } = mount(around(source), live);
    await waitFor(() => getByText(element, FALLBACK));
    setText("A later reply.");
    expect(element.textContent).toBe("A later reply.\n");
    dispose?.();
    document.body.replaceChildren();
  }
});

/** A control beside a text, a chart number and a part that the condition shows, which all read its value. */
const page = (control: string, start: string, text: string, number: string, condition: string) => around([
  "root = Stack([c, t, b, p])", start, `c = ${control}`, `t = Text("Now " + ${text})`,
  `b = BarChart(["Kale"], [${number}])`, `p = ${condition} ? Text("Shown part") : null`,
].join("\n"));

it("changes a text, a chart number and a part with a Toggle, which keeps its node and the focus", async () => {
  const { element } = mount(page('Toggle(on ? "Trash on" : "Trash off", $on)\non = $on', "$on = true", '($on ? "yes" : "no")', "$on ? 54 : 3", "$on"));
  const toggle = await waitFor(() => getByRole<HTMLInputElement>(element, "checkbox", { name: "Trash on" }));
  expect(toggle.checked).toBe(true);
  getByText(element, "Now yes");
  getByText(element, "54");
  getByText(element, "Shown part");
  toggle.focus();
  toggle.click();
  getByText(element, "Now no");
  getByText(element, "3");
  expect(queryByText(element, "Shown part")).toBeNull();
  expect(queryByText(element, PARTIAL)).toBeNull();
  expect(getByRole(element, "checkbox", { name: "Trash off" })).toBe(toggle);
  expect(document.activeElement).toBe(toggle);
  toggle.click();
  getByText(element, "Shown part");
});

const slide = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

it("changes a text, a chart number and a part with a Slider, which gives its value with the unit", async () => {
  const { element } = mount(page('Slider("Cap", 20, 100, $cap, 10, "$")', "$cap = 60", "$cap", "$cap", "$cap > 60"));
  const slider = await waitFor(() => getByRole<HTMLInputElement>(element, "slider", { name: "Cap" }));
  expect(slider.value).toBe("60");
  expect(slider.getAttribute("aria-valuetext")).toBe("$60");
  expect(queryByText(element, "Shown part")).toBeNull();
  slider.focus();
  slide(slider, "80");
  getByText(element, "Now 80");
  getByText(element, "80");
  getByText(element, "Shown part");
  expect(slider.getAttribute("aria-valuetext")).toBe("$80");
  expect(document.activeElement).toBe(slider);
});

it.each([
  ["no start value", "", "2"],
  ["a start value under the range", "$n = -7", "2"],
  ["a start value over the range", "$n = 70", "9"],
])("gives a Slider with %s the end of its range, for itself and for a text", async (_name, start, expected) => {
  const { element } = mount(around(`root = Stack([s, t])\n${start}\ns = Slider("Seats", 2, 9, $n)\nt = Text("Seats: " + $n)`));
  await waitFor(() => getByText(element, `Seats: ${expected}`));
  expect(getByRole<HTMLInputElement>(element, "slider", { name: "Seats" }).value).toBe(expected);
});

it("moves a Slider from 5 to 4 when its maximum changes to 4", async () => {
  const { element } = mount(around('root = Stack([c, s, t])\n$small = false\n$n = 5\nc = Toggle("Small", $small)\ns = Slider("Seats", 1, $small ? 4 : 5, $n)\nt = Text("Seats: " + $n)'));
  (await waitFor(() => getByRole(element, "checkbox", { name: "Small" }))).click();
  getByText(element, "Seats: 4");
  expect(getByRole<HTMLInputElement>(element, "slider", { name: "Seats" }).value).toBe("4");
});

it.each([
  'Slider("Seats", $n == 0 ? 1 : -1, $n == 0 ? 2 : 0, $n)',
  'Stack([$n == 0 ? Slider("Low", 1, 2, $n) : null, $n == 1 ? Slider("High", -1, 0, $n) : null])',
])("does not freeze when a range or a place depends on the value: %s", async (control) => {
  const { element, setText } = mount(around(`root = Stack([s])\n$n = 0\ns = ${control}`));
  await waitFor(() => expect(getAllByRole(element, "slider").length).toBe(1));
  setText("A later reply.");
  expect(element.textContent).toBe("A later reply.\n");
});

it("leaves out a Slider without a range, with one line below the block", async () => {
  const { element } = mount(around('root = Stack([h, s])\nh = Heading("Seed order")\ns = Slider("Seats", 5, 5, $n)'));
  await waitFor(() => getByText(element, PARTIAL));
  expect(queryByRole(element, "slider")).toBeNull();
});

const opts = '[{value: "a", label: "First"}, {value: "b", label: "Second", description: "Slow", recommended: true}]';
const picked = (name: string, value: string) => page(name, `$v = "${value}"`, "$v", '$v == "b" ? 7 : 4', '$v == "b"');
const both = async (element: HTMLElement) => {
  getByText(element, "Now b");
  getByText(element, "7");
  getByText(element, "Shown part");
};

it("changes a text, a chart number and a part with Tabs, which keep the button and the focus", async () => {
  const { element } = mount(picked(`Tabs(${opts}, $v)`, "a"));
  const second = await waitFor(() => getByRole(element, "button", { name: "Second" }));
  expect(getByRole(element, "button", { name: "First" }).getAttribute("aria-pressed")).toBe("true");
  second.focus();
  second.click();
  await both(element);
  expect(second.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(second);
});

it("changes a text, a chart number and a part with a Choice", async () => {
  const { element } = mount(picked(`Choice(${opts}, $v)`, "a"));
  const second = await waitFor(() => getByRole<HTMLInputElement>(element, "radio", { name: /Second/ }));
  getByText(element, "Recommended");
  getByText(element, "Slow");
  second.focus();
  second.click();
  await both(element);
  expect(second.checked).toBe(true);
  expect(document.activeElement).toBe(second);
});

it("changes a text, a chart number and a part with a Select", async () => {
  const { element } = mount(picked(`Select("Pick", ${opts}, $v)`, "a"));
  const select = await waitFor(() => getByRole<HTMLSelectElement>(element, "combobox", { name: "Pick" }));
  expect(select.value).toBe("a");
  select.value = "b";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await both(element);
});

it("changes a text, a chart number and a part with an Input", async () => {
  const { element } = mount(picked('Input("Code", $v)', "a"));
  const input = await waitFor(() => getByRole<HTMLInputElement>(element, "textbox", { name: "Code" }));
  expect(input.value).toBe("a");
  expect(input.maxLength).toBe(2000);
  input.focus();
  slide(input, "b");
  await both(element);
  expect(document.activeElement).toBe(input);
});

it("gives a number from a number Input, and an empty text without a number", async () => {
  const { element } = mount(around('root = Stack([i, t])\n$n = "abc"\ni = Input("Seats", $n, "", "number")\nt = Text("Sum: " + ($n + 5) + " [" + $n + "]")'));
  const input = await waitFor(() => getByRole<HTMLInputElement>(element, "spinbutton", { name: "Seats" }));
  getByText(element, "Sum: 5 []");
  slide(input, "12");
  getByText(element, "Sum: 17 [12]");
  slide(input, "");
  getByText(element, "Sum: 5 []");
});

it("gives Tabs the first item for a value that is not in the items", async () => {
  const { element } = mount(picked(`Tabs(${opts}, $v)`, "z"));
  await waitFor(() => getByText(element, "Now a"));
  expect(getByRole(element, "button", { name: "First" }).getAttribute("aria-pressed")).toBe("true");
});

it("selects nothing in a Choice for a value that is not in the options", async () => {
  const { element } = mount(around(`root = Stack([c, t])\n$v = "z"\nc = Choice(${opts}, $v)\nt = Text($v == null ? "Nothing" : "Value " + $v)`));
  await waitFor(() => getByText(element, "Nothing"));
  expect(getAllByRole<HTMLInputElement>(element, "radio").filter((radio) => radio.checked)).toEqual([]);
});

it("shows the empty entry of a Select for a value that is not in the options", async () => {
  const { element } = mount(around(`root = Stack([s, t])\n$v = "z"\ns = Select("Pick", ${opts}, $v)\nt = Text($v == null ? "Nothing" : "Value " + $v)`));
  await waitFor(() => getByText(element, "Nothing"));
  const select = getByRole<HTMLSelectElement>(element, "combobox", { name: "Pick" });
  expect(select.selectedOptions[0].textContent).toBe("Choose…");
});

it("shows the same value in two controls with one variable", async () => {
  const { element } = mount(around(`root = Stack([c, s])\n$v = "a"\nc = Choice(${opts}, $v)\ns = Select("Pick", ${opts}, $v)`));
  (await waitFor(() => getByRole(element, "radio", { name: /Second/ }))).click();
  expect(getByRole<HTMLSelectElement>(element, "combobox", { name: "Pick" }).value).toBe("b");
});

it("turns a control with a plain value off, and counts a Toggle without a value as off", async () => {
  const { element } = mount(around('root = Stack([a, b, t])\na = Toggle("Plain", true)\nb = Toggle("Empty", $e)\nt = Text($e == false ? "is off" : "no value")'));
  const plain = await waitFor(() => getByRole<HTMLInputElement>(element, "checkbox", { name: "Plain" }));
  expect([plain.checked, plain.disabled]).toEqual([true, true]);
  getByText(element, "is off");
});

it.each([["Tabs([], $v)"], ["Choice([], $v)"], ['Select("Pick", [], $v)']])("leaves out %s, which has no option", async (control) => {
  const { element } = mount(around(`root = Stack([h, c])\nh = Heading("Seed order")\nc = ${control}`));
  await waitFor(() => getByText(element, PARTIAL));
});

it("shows markup in a label, an option and an Input as text, also from a computed text", async () => {
  const h = "<img src=x onerror=alert(1)>";
  const { element } = mount(around(`root = Stack([c, s, i, g])\n$v = "${h}"\nc = Choice([{value: "a", label: "${h}", description: $v}], $p)\ns = Select($v + "!", [{value: "a", label: "x ${h}"}], $q)\ni = Input("Note", $v)\ng = Toggle($v, $on)`));
  await waitFor(() => getByRole(element, "textbox", { name: "Note" }));
  expect(element.querySelector("img")).toBeNull();
  expect(getByRole<HTMLInputElement>(element, "textbox", { name: "Note" }).value).toBe(h);
  getByRole(element, "checkbox", { name: h });
});

const controlsSource = [
  "root = Stack([h, tabs, choice, pick, flag, cap, note, sum, part])", 'h = Heading("Seed order")', "$view = \"a\"", "$on = true",
  "$cap = 60", '$note = "x"', `tabs = Tabs(${opts}, $view)`, `choice = Choice(${opts}, $view)`,
  `pick = Select("Pick", ${opts}, $view)`, 'flag = Toggle("Flag", $on)', 'cap = Slider("Cap", 20, 100, $cap, 10, "$")',
  'note = Input("Note", $note, "Type")', "free = $on ? @Round($cap / 3, 1) : -1", 'sum = Text("Free: " + free)',
  'part = $on && !($cap <= 20) ? Text("Part " + $note) : null',
].join("\n");

it("never shows source or a fallback while a page with controls is written, and keeps each control off", async () => {
  const text = `The plan.\n\n${fence(controlsSource)}\n\nDone.`;
  const { element, setText, setRunning } = mount("", true);
  for (let end = 1; end <= text.length; end++) {
    setText(text.slice(0, end));
    await Promise.resolve();
    expect(element.textContent, text.slice(0, end)).not.toMatch(/openui|root|Stack\(|\$view|\$on|\$cap =|@Rou|could not be drawn/);
    const on = element.querySelectorAll(".drawn-block :is(input, select, textarea, button):not(:disabled)");
    expect(on.length, text.slice(0, end)).toBe(0);
  }
  await waitFor(() => getByText(element, "Free: 20"));
  getByText(element, "Part x");
  setRunning(false);
  await waitFor(() => expect(getByRole<HTMLInputElement>(element, "checkbox", { name: "Flag" }).disabled).toBe(false));
  expect(getByRole<HTMLInputElement>(element, "slider", { name: "Cap" }).disabled).toBe(false);
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("shows the start values in the first frame", async () => {
  const { element } = mount("", true);
  dispose?.();
  document.body.replaceChildren();
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    const line = [...document.querySelectorAll(".drawn-block p")].map((node) => node.textContent).join();
    if (line) seen.push(line);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  const next = mount(around('root = Stack([t])\n$on = true\nt = Text($on ? "on" : "off")'));
  await waitFor(() => getByText(next.element, "on"));
  observer.disconnect();
  expect(new Set(seen)).toEqual(new Set(["on"]));
  expect(element.isConnected).toBe(false);
});

it("draws the stored message with the six controls", async () => {
  const { element } = mount(controlsMessage);
  await waitFor(() => getByText(element, "Well below the cap."));
  expect(getAllByRole(element, "button").map((tab) => [tab.textContent, tab.getAttribute("aria-pressed")]))
    .toEqual([["Raised beds", "true"], ["Pots", "false"]]);
  expect(getByRole<HTMLInputElement>(element, "radio", { name: /Kale/ }).checked).toBe(true);
  getByText(element, "Hardy in frost.");
  expect(getByRole<HTMLSelectElement>(element, "combobox", { name: "Label language" }).value).toBe("");
  expect(getByRole<HTMLInputElement>(element, "checkbox", { name: "Count the rain" }).checked).toBe(true);
  expect(getByRole<HTMLInputElement>(element, "slider", { name: "Weekly cap" }).value).toBe("60");
  expect(getByRole<HTMLInputElement>(element, "textbox", { name: "Note" }).value).toBe("North side first");
  getByText(element, "$30");
  getByText(element, "Beds get water at dawn.");
  getByText(element, "Tell me if the cap is wrong.");
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("does not correct a value again when the message mounts again", async () => {
  const values = new Map<string, unknown>();
  const source = fence('root = Stack([s, t])\n$n = 0\ns = Slider("Seats", $n == 0 ? 1 : -1, $n == 0 ? 2 : 0, $n)\nt = Text("N: " + $n)');
  for (let mounted = 0; mounted < 3; mounted++) {
    dispose = render(() => <MessageBody class="answer" text={source} drawing={{ live: false, controls: true, values, disclosures: new Map() }} />, document.body);
    await waitFor(() => getByText(document.body, "N: 1"));
    dispose();
    document.body.replaceChildren();
  }
});

it("stays quick with a control that has many entries", async () => {
  const { element } = mount(around(`root = Tabs([${Array(6_600).fill("a").join(",")},b], $v)\na = {value: "a", label: "A"}\nb = {value: "b", label: "Last"}`));
  const last = await waitFor(() => getByText(element, "Last"), { timeout: 20_000 });
  const started = performance.now();
  last.click();
  expect(performance.now() - started).toBeLessThan(500);
  expect(last.getAttribute("aria-pressed")).toBe("true");
}, 30_000);

it("draws the buttons of a stored message, off where nothing can answer", async () => {
  const { element } = mount(buttonMessage);
  await waitFor(() => getByRole(element, "button", { name: "Order the seeds" }));
  expect(getAllByRole(element, "button").map((button) => [button.textContent, button.getAttribute("aria-disabled"), button.dataset.kind]))
    .toEqual([["Order the seeds", "true", "primary"], ["Wait a week", "true", "secondary"], ["Not now", "true", "primary"]]);
  getByText(element, "Press one when you are ready.");
  expect(queryByText(element, PARTIAL)).toBeNull();
});

it("draws a LineChart, a Flow and a Diagram again when a control changes their values", async () => {
  const { element } = mount(around([
    "root = Stack([c, l, f, d])", "$big = false", 'c = Toggle("Big", $big)',
    'l = LineChart(["Mon"], [{name: "Kale", values: [$big ? 18 : 9]}])',
    'f = Flow([{id: "a", label: $big ? "Large shed" : "Small shed"}], [])',
    'd = Diagram($big ? "stateDiagram-v2\\n [*] --> Closed" : "stateDiagram-v2\\n [*] --> Open")',
  ].join("\n")));
  await waitFor(() => expect(drawing(element)?.querySelector("svg")?.textContent).toContain("Open"), { timeout: 5_000 });
  getByText(element, "Kale: Mon 9");
  expect(parts(element)).toEqual(["Small shed"]);
  getByRole<HTMLInputElement>(element, "checkbox", { name: "Big" }).click();
  await waitFor(() => expect(drawing(element)?.querySelector("svg")?.textContent).toContain("Closed"), { timeout: 5_000 });
  getByText(element, "Kale: Mon 18");
  expect(parts(element)).toEqual(["Large shed"]);
  expect(queryByText(element, PARTIAL)).toBeNull();
});

const mockupSource = (html: string, device = "") =>
  around(`root = Stack([m])\nm = Mockup(${JSON.stringify(html)}${device && `, "${device}"`})`);

/** The frame of a Mockup, after its fixed page loaded. The fixed page says `null` for each HTML that it starts. */
async function mockupFrame(element: HTMLElement, { starts = true } = {}) {
  const frame = await waitFor(() => getByTitle<HTMLIFrameElement>(element, "Mockup"));
  const sent: string[] = [];
  function tell(data: unknown, source: Window | null = frame.contentWindow) {
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  }
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
    sent.push(message as string);
    if (starts) tell(null);
  });
  frame.dispatchEvent(new Event("load"));
  return { frame, sent, tell };
}

it("keeps a calm placeholder for a Mockup while its reply is written, and shows none of its HTML", async () => {
  const text = around('root = Stack([h, m])\nh = Heading("Seed order")\nm = Mockup("<h1>Sow kale</h1>")');
  const { element, setText } = mount("", true);
  for (let end = 1; end <= text.indexOf("\n```\n\nAfter"); end++) {
    setText(text.slice(0, end));
    await Promise.resolve();
    expect(element.textContent, text.slice(0, end)).not.toMatch(/Sow|<h1|Mockup\(/);
  }
  // The heading shows that the block is drawn, and not only the note of the loading renderer.
  await waitFor(() => getByRole(element, "heading", { name: "Seed order" }));
  expect(getByText(element, "Drawing…").style.height).toBe("200px");
  expect(queryByTitle(element, "Mockup")).toBeNull();
});

it("sends a finished Mockup to its locked frame and shows it from the first height", async () => {
  const { element } = mount(mockupSource("<h1>Order seeds</h1>"));
  const { frame, sent } = await mockupFrame(element);
  expect(frame.getAttribute("src")).toBe("/api/mockup-frame");
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/^<!doctype html><html lang="en">/);
  expect(sent[0]).toContain('<meta name="viewport" content="width=device-width');
  expect(sent[0].endsWith("<h1>Order seeds</h1>")).toBe(true);
  expect(element.textContent).not.toContain("Order seeds");
  getByText(element, "Drawing…");
});

it.each([["", "200px"], ["phone", "360px"]])("keeps the space of a %s screen before the first height", async (device, height) => {
  const { element } = mount(mockupSource("<p>x</p>", device));
  const { frame } = await mockupFrame(element);
  expect(frame.style.height).toBe(height);
});

it("takes the height of the Mockup between 40 and 900 px, then only grows", async () => {
  const { element } = mount(mockupSource("<p>x</p>"));
  const { frame, tell } = await mockupFrame(element);
  tell(500.4);
  expect(frame.style.height).toBe("500.4px");
  expect(queryByText(element, "Drawing…")).toBeNull();
  tell(300);
  expect(frame.style.height).toBe("500.4px");
  tell(5000);
  expect(frame.style.height).toBe("900px");
});

it.each([[3, "40px"], [130, "130px"]])("sets the frame of a Mockup to a first height of %s px", async (reported, height) => {
  const { element } = mount(mockupSource("<p>x</p>"));
  const { frame, tell } = await mockupFrame(element);
  tell(reported);
  expect(frame.style.height).toBe(height);
});

it("ignores each message that is not a finite number from its own frame, and keeps waiting at 0", async () => {
  const { element } = mount(mockupSource("<p>x</p>"));
  const { frame, tell } = await mockupFrame(element);
  for (const data of ["500", { height: 500 }, { type: "mage-oauth" }, Number.NaN, Infinity, null]) tell(data);
  tell(500, window);
  tell(500, null);
  tell(0);
  expect(frame.style.height).toBe("200px");
  getByText(element, "Drawing…");
});

it("lets a Mockup get smaller at a new width", async () => {
  const widths: ((width: number) => void)[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: unknown[]) => void) { widths.push((width) => callback([{ contentRect: { width } }])); }
    observe() {}
    disconnect() {}
  });
  const { element } = mount(mockupSource("<p>x</p>"));
  const { frame, tell } = await mockupFrame(element);
  widths.forEach((resize) => resize(390));
  tell(600);
  widths.forEach((resize) => resize(390));
  tell(300);
  expect(frame.style.height).toBe("600px");
  widths.forEach((resize) => resize(700));
  tell(300);
  expect(frame.style.height).toBe("300px");
  vi.unstubAllGlobals();
});

const STOPPED = "This mockup does not respond.";

it("removes the frame of a Mockup that does not answer for 10 seconds, and starts it again on Try again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(mockupSource("<p>silent</p>"));
  await mockupFrame(element);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(queryByText(element, STOPPED)).toBeNull();
  await vi.advanceTimersByTimeAsync(2_000);
  getByText(element, STOPPED);
  expect(queryByTitle(element, "Mockup")).toBeNull();
  getByRole(element, "button", { name: "Try again" }).click();
  expect(queryByText(element, STOPPED)).toBeNull();
  const { sent, tell } = await mockupFrame(element);
  expect(sent).toHaveLength(1);
  tell(300);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(queryByText(element, STOPPED)).toBeNull();
  vi.useRealTimers();
});

it("does not start a Mockup again that never answered, and one that answered starts", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const first = mount(mockupSource("<p>never</p>"));
  await mockupFrame(first.element);
  await vi.advanceTimersByTimeAsync(11_000);
  dispose?.();
  document.body.replaceChildren();
  const again = mount(mockupSource("<p>never</p>"));
  await waitFor(() => getByText(again.element, STOPPED));
  expect(queryByTitle(again.element, "Mockup")).toBeNull();
  dispose?.();
  document.body.replaceChildren();
  const good = mount(mockupSource("<p>good</p>"));
  (await mockupFrame(good.element)).tell(0);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(queryByText(good.element, STOPPED)).toBeNull();
  dispose?.();
  document.body.replaceChildren();
  const back = mount(mockupSource("<p>good</p>"));
  await mockupFrame(back.element);
  expect(queryByText(back.element, STOPPED)).toBeNull();
  vi.useRealTimers();
});

it("saves the mark of a Mockup before it sends the HTML, so a page that freezes keeps it", async () => {
  localStorage.clear();
  const { element } = mount(mockupSource("<p>freezes</p>"));
  const frame = await waitFor(() => getByTitle<HTMLIFrameElement>(element, "Mockup"));
  const marks: number[] = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => { marks.push(localStorage.length); });
  frame.dispatchEvent(new Event("load"));
  expect(marks).toEqual([1]);
  window.dispatchEvent(new MessageEvent("message", { data: null, source: frame.contentWindow }));
  window.dispatchEvent(new MessageEvent("message", { data: 300, source: frame.contentWindow }));
  expect(localStorage.length).toBe(0);
});

it("starts two equal Mockups, and one that left the page before it answered leaves no mark", async () => {
  localStorage.clear();
  const twice = around('root = Stack([a, b])\na = Mockup("<p>twin</p>")\nb = Mockup("<p>twin</p>")');
  const { element } = mount(twice);
  await waitFor(() => expect(getAllByTitle(element, "Mockup")).toHaveLength(2));
  for (const frame of getAllByTitle<HTMLIFrameElement>(element, "Mockup")) {
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    frame.dispatchEvent(new Event("load"));
  }
  expect(queryByText(element, STOPPED)).toBeNull();
  dispose?.();
  expect(localStorage.length).toBe(0);
});

const switched = around('root = Stack([t, m])\n$v = "a"\nt = Tabs([{value: "a", label: "First"}, {value: "b", label: "Second"}, {value: "c", label: "Third"}], $v)\nm = Mockup("<p>case " + $v + "</p>")');

it("starts a Mockup again after a change of a control, at most each 200 ms, and keeps the old height until it answers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(switched);
  const { frame, sent, tell } = await mockupFrame(element);
  tell(500);
  await vi.advanceTimersByTimeAsync(1_000);
  getByRole(element, "button", { name: "Second" }).click();
  expect(sent).toHaveLength(2);
  expect(sent[1].endsWith("<p>case b</p>")).toBe(true);
  expect(frame.style.height).toBe("500px");
  getByRole(element, "button", { name: "Third" }).click();
  getByRole(element, "button", { name: "First" }).click();
  await vi.advanceTimersByTimeAsync(100);
  expect(sent).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(150);
  expect(sent).toHaveLength(3);
  expect(sent[2].endsWith("<p>case a</p>")).toBe(true);
  tell(120);
  expect(frame.style.height).toBe("120px");
  vi.useRealTimers();
});

it("starts a Mockup again with the new colors after a change of the theme", async () => {
  document.documentElement.style.setProperty("--ink", "#101010");
  const { element } = mount(mockupSource("<p>theme</p>"));
  const { sent, tell } = await mockupFrame(element);
  tell(300);
  expect(sent[0]).toContain("--ink:#101010");
  document.documentElement.style.setProperty("--ink", "#f0f0f0");
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toContain("--ink:#f0f0f0");
  document.documentElement.removeAttribute("style");
});

it("starts new HTML in a Mockup that did not respond before", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(switched);
  await mockupFrame(element);
  await vi.advanceTimersByTimeAsync(11_000);
  getByRole(element, "button", { name: "Second" }).click();
  const { sent } = await mockupFrame(element);
  expect(sent[0].endsWith("<p>case b</p>")).toBe(true);
  expect(queryByText(element, STOPPED)).toBeNull();
  vi.useRealTimers();
});

it("gives the focus back when a Mockup takes it before its first height, and not after", async () => {
  const field = document.body.appendChild(document.createElement("textarea"));
  const { element } = mount(mockupSource("<p>focus</p>"));
  const { frame, tell } = await mockupFrame(element);
  field.focus();
  frame.focus();
  await waitFor(() => expect(document.activeElement).toBe(field));
  tell(300);
  frame.focus();
  await new Promise((done) => setTimeout(done, 10));
  expect(document.activeElement).toBe(frame);
});

it("leaves no mark of a Mockup that still waits when the person leaves the page", async () => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(switched);
  const { sent } = await mockupFrame(element);
  expect(localStorage.length).toBe(1);
  window.dispatchEvent(new Event("pagehide"));
  expect(localStorage.length).toBe(0);
  // The page can still send while it unloads, for example after a change of the theme.
  await vi.advanceTimersByTimeAsync(300);
  getByRole(element, "button", { name: "Second" }).click();
  expect(sent).toHaveLength(2);
  expect(localStorage.length).toBe(0);
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(300);
  getByRole(element, "button", { name: "Third" }).click();
  expect(localStorage.length).toBe(1);
  vi.useRealTimers();
});

it("does not take a late height of the HTML before as the answer of new HTML", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(switched);
  const first = await mockupFrame(element, { starts: false });
  first.tell(null);
  first.tell(500);
  await vi.advanceTimersByTimeAsync(1_000);
  getByRole(element, "button", { name: "Second" }).click();
  expect(first.sent).toHaveLength(2);
  // The fixed page posted this before the new HTML reached it, and then the new HTML never answers.
  first.tell(120);
  expect(first.frame.style.height).toBe("500px");
  await vi.advanceTimersByTimeAsync(11_000);
  getByText(element, STOPPED);
  vi.useRealTimers();
});

it("waits for the start of the last HTML, when two went out before the first one started", async () => {
  // An earlier test left the mark of "case b": it never answered.
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { element } = mount(switched);
  const { frame, sent, tell } = await mockupFrame(element, { starts: false });
  await vi.advanceTimersByTimeAsync(1_000);
  getByRole(element, "button", { name: "Second" }).click();
  expect(sent).toHaveLength(2);
  // The first HTML starts and tells its height. The second one never answers.
  tell(null);
  tell(500);
  expect(frame.style.height).toBe("200px");
  await vi.advanceTimersByTimeAsync(11_000);
  getByText(element, STOPPED);
  vi.useRealTimers();
});
