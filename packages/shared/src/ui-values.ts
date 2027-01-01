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
