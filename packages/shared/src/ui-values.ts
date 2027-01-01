/** How a drawn block reads the values of a component. The drawing and the plain text use the same rules. */
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A number has at most two decimals. */
const rounded = (value: number) => String(Math.round(value * 100) / 100);

/** A text, number or boolean as text, and "–" for anything else: the parser does not check each prop. */
export function shown(value: unknown): string {
  if (typeof value === "number") return rounded(value);
  return typeof value === "string" || typeof value === "boolean" ? String(value) : "–";
}

/** "$" and the other currency signs go before the number, "%" directly after it, a word after a space. */
export function withUnit(amount: string, unit: unknown): string {
  const [, sign = "", word = ""] = String(unit ?? "").trim().match(/^([$€£])?(.*)$/s) ?? [];
  const after = word.trim();
  return `${sign}${amount}${!after || after === "%" ? after : ` ${after}`}`;
}

/** A value of a Compare row. "good:" and "bad:" say whether it speaks for the option. */
export function verdict(value: unknown): { verdict: "" | "pro" | "con"; text: string } {
  const source = typeof value === "string" ? value.trim() : "";
  const marked = source.match(/^(good|bad):\s*(.*)$/is);
  if (!marked) return { verdict: "", text: source || "–" };
  return { verdict: marked[1].toLowerCase() === "good" ? "pro" : "con", text: marked[2] };
}

/** No value may show when the places can be wrong: a live component waits, and a finished one cannot be drawn. */
export function keptPlaces<T>(values: T[], moved: boolean, live: boolean): T[] {
  if (moved && !live) throw new Error("An entry that gives the values their places is lost.");
  return moved ? [] : values;
}

/**
 * The rows with one cell for each column. The parser leaves out a wrong entry and moves the others, so a live row waits
 * for all its cells, and a finished block with a short row cannot be drawn.
 */
export function fullRows<T>(rows: T[], cells: (row: T) => unknown[], columns: number, live: boolean): T[] {
  const full = rows.filter((row) => cells(row).length === columns);
  if (!live && full.length !== rows.length) throw new Error("A row does not have one cell for each column.");
  return full;
}

export type Bar = { low?: number; high: number };

/** A number of a chart, as it shows. */
export const chartNumber = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** A number or a list of one or two numbers, else nothing to draw. */
function bar(value: unknown): Bar | undefined {
  const ends = Array.isArray(value) ? value : [value];
  if (ends.length < 1 || ends.length > 2 || !ends.every((end): end is number => typeof end === "number")) return;
  return ends.length === 2 ? { low: ends[0], high: ends[1] } : { high: ends[0] };
}

/** The bars of a BarChart, one for each value. Throws when a finished chart would show a value at a wrong label. */
export function chartBars(props: Record<string, unknown>, moved: boolean, live: boolean): (Bar | undefined)[] {
  const values = list(props.values);
  const drawn = values.map(bar);
  // A value without its own label would show at the wrong one.
  if (!live && (values.length !== list(props.labels).length || drawn.some((entry, index) => !entry && values[index] !== null))) {
    throw new Error("The chart does not have one value for each label.");
  }
  return keptPlaces(drawn, moved, live);
}

/** A number of a line chart. A small one keeps its first digits, so that it never reads as 0. */
export const lineNumber = (value: number) => {
  const size = Math.abs(value);
  // A tiny one in full would be so long that it leaves no room for the lines.
  if (size > 0 && size < 1e-6) return String(Number(value.toPrecision(3)));
  return size < 1 ? value.toLocaleString("en-US", { maximumSignificantDigits: 3 }) : chartNumber(value);
};

export type Line = { name: string; values: (number | null)[] };

/** The lines of a LineChart. `null` is a gap. Throws when a finished chart would show a value at a wrong label. */
export function chartLines(props: Record<string, unknown>, moved: boolean, live: boolean): Line[] {
  const series = list(props.series).map((entry) => isRecord(entry) ? entry : {});
  const labels = list(props.labels).length;
  const wrong = (values: unknown[]) => values.length !== labels || values.some((value) => value !== null && typeof value !== "number");
  if (!live && (series.length < 1 || series.length > 4 || series.some((entry) => wrong(list(entry.values))))) {
    throw new Error("A line chart needs one to four series with one value for each label.");
  }
  return keptPlaces(series.slice(0, 4).map((entry) => ({
    name: shown(entry.name),
    values: list(entry.values).map((value) => typeof value === "number" ? value : null),
  })), moved, live);
}

export type FlowNode = { id: string; label: string; detail: string; main: boolean };
export type FlowLink = { from: string; to: string; label: string; back: boolean };

const FLOW = { parts: 100, links: 200, characters: 200 };

/** The parts and links of a Flow. Throws for a Flow that cannot be drawn as the agent means it. */
export function flowParts(props: Record<string, unknown>, moved: boolean): { nodes: FlowNode[]; links: FlowLink[] } {
  const wrong = (reason: string): never => { throw new Error(reason); };
  // The limits keep the layout fast: a small block can hold thousands of parts.
  if (list(props.nodes).length > FLOW.parts || list(props.links).length > FLOW.links) wrong("A flow is too large.");
  const text = (value: unknown) => {
    const result = value === undefined || value === null ? "" : shown(value);
    return result.length > FLOW.characters ? wrong("A text of a flow is too long.") : result;
  };
  const nodes = list(props.nodes).filter(isRecord)
    .map((node) => ({ id: shown(node.id), label: text(node.label), detail: text(node.detail), main: node.main === true }));
  const ids = new Set(nodes.map((node) => node.id));
  if (!nodes.length || ids.size !== nodes.length) wrong("A flow needs parts, each with its own ID.");
  const links = list(props.links).map((link) => {
    if (!isRecord(link)) return wrong("A link of a flow is lost.");
    const from = shown(link.from);
    const to = shown(link.to);
    if (!ids.has(from) || !ids.has(to)) wrong("A link of a flow has no part at an end.");
    return { from, to, label: text(link.label), back: link.back === true };
  });
  if (moved) wrong("A link of a flow is lost.");
  return { nodes, links };
}

/** The variable that a control writes, for a bound value. A control with a plain value has none. */
export const boundVariable = (value: unknown): string | undefined =>
  isRecord(value) && value.__reactive === "assign" ? String(value.target) : undefined;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The range of a Slider. A step of 0 or less counts as 1. Throws when there is no range. */
export function sliderRange(props: Record<string, unknown>): { min: number; max: number; step: number } {
  const { min, max, step } = props;
  if (!finite(min) || !finite(max) || !(min < max)) throw new Error("The slider does not have a range.");
  return { min, max, step: finite(step) && step > 0 ? step : 1 };
}

export type Option = { value: string; label: string; description: unknown; recommended: boolean };

/** The options of a Choice or Select, and the items of Tabs. Throws when there is none. */
export function controlOptions(values: unknown): Option[] {
  const options = list(values).filter(isRecord).map((option) => ({
    value: shown(option.value),
    label: shown(option.label),
    description: option.description,
    recommended: option.recommended === true,
  }));
  if (!options.length) throw new Error("The control does not have an option.");
  return options;
}

const INPUT_CHARACTERS = 2_000;

/**
 * What a control shows for a value, which is also what the other parts must use. The drawing and the plain text
 * correct a start value with this. Throws for a control that cannot draw.
 */
export function controlValue(typeName: string, props: Record<string, unknown>, value: unknown): unknown {
  if (typeName === "Toggle") return value === true;
  if (typeName === "Slider") {
    const { min, max } = sliderRange(props);
    return finite(value) ? Math.min(max, Math.max(min, value)) : min;
  }
  if (typeName === "Tabs" || typeName === "Choice" || typeName === "Select") {
    const options = controlOptions(typeName === "Tabs" ? props.items : props.options);
    if (options.some((option) => option.value === value)) return value;
    return typeName === "Tabs" ? options[0].value : null;
  }
  if (typeName === "Input" && props.kind === "number") {
    const number = typeof value === "string" && value.trim() ? Number(value) : value;
    return finite(number) ? number : "";
  }
  return typeof value === "string" ? value.slice(0, INPUT_CHARACTERS) : value;
}

/**
 * The sentence that a press of a `Button` sends: the trimmed message of its action, and without an action its label.
 * Throws for an action that is not one `@ToAssistant`, so the component is left out.
 */
export function buttonSentence(props: Record<string, unknown>): string {
  const { action, label } = props;
  if (action === undefined || action === null) return shown(label).trim();
  const steps = isRecord(action) ? list(action.steps) : [];
  const [step] = steps;
  if (steps.length !== 1 || !isRecord(step) || step.type !== "continue_conversation") throw new Error("not one @ToAssistant");
  return shown(step.message ?? "").trim();
}
