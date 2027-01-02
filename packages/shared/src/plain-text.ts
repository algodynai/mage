/** The readable text of the drawn blocks in a message, for each place that cannot draw them. */
import type { ElementNode } from "@openuidev/lang-core";
import { createRendererRuntime } from "@openuidev/lang-core/runtime";
import { Lexer } from "marked";
import { childElements, countParts, drawableProgram, lostParts, movedPlaces } from "./ui-block.js";
import { uiLibrary, type UiComponentName } from "./ui-catalog.js";
import { visualSource, withoutCutFence, type VisualSource } from "./ui-fence.js";
import {
  boundVariable, buttonSentence, chartBars, chartLines, chartNumber, controlOptions, controlValue, flowParts, fullRows, isRecord,
  keptPlaces, lineNumber, list, shown, sliderRange, verdict, withUnit,
} from "./ui-values.js";

/** The two lines that the drawing shows for a block that it cannot draw in full. */
const NOT_DRAWN = "This visual could not be drawn.";
const PART_LOST = "A part of this visual could not be drawn.";
/**
 * A table writes each column name on each row, and a comparison each point for each option, so a small source can give
 * a very long text.
 */
const MAX_CHARACTERS = 200_000;

class TooLong extends Error {}

type Props = Record<string, unknown>;
type Write = {
  /** A text of the agent, on one line, as it draws. */
  line: (value: unknown) => string;
  /** The children of a container, with an empty line between them. */
  children: () => string;
  /** What a control shows, as the drawing corrects it. */
  value: () => unknown;
};

const LIST_MARKS: Record<string, string> = { pro: "- ✓ ", con: "- ✗ " };
const VERDICT_MARKS = { "": "", pro: "✓ ", con: "✗ " };
const STEP_STATES = new Set(["done", "current", "next", "failed"]);

/** A code block with a fence that the code cannot close. */
function fenced(value: unknown, language: string) {
  const code = shown(value);
  const fence = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${fence}${language}\n${code}\n${fence}`;
}

const titled = (title: string, body: string) => [title && `**${title}**`, body].filter(Boolean).join("\n\n");
const stack = (_: Props, write: Write) => write.children();
const plain = (props: Props, write: Write) => write.line(props.text);

/** One line for each option or item, with the preset one marked. */
function optionLines(values: unknown, write: Write, full = false): string {
  const preset = write.value();
  return controlOptions(values).map((option) => {
    const notes = [option.value === preset && "preset", full && option.recommended && "recommended"].filter(Boolean).join(", ");
    const label = full ? `**${write.line(option.label)}**` : write.line(option.label);
    const detail = full && option.description ? `: ${write.line(option.description)}` : "";
    return `- ${label}${notes ? ` (${notes})` : ""}${detail}`;
  }).join("\n");
}

const texts: Record<UiComponentName, (props: Props, write: Write, moved: boolean) => string> = {
  Stack: stack,
  Tabs: (props, write) => optionLines(props.items, write),
  Choice: (props, write) => optionLines(props.options, write, true),
  Select: (props, write) => `**${write.line(props.label)}:**\n${optionLines(props.options, write)}`,
  Toggle: (props, write) => `**${write.line(props.label)}:** ${write.value() ? "on" : "off"}`,
  Slider: (props, write) => {
    const { min, max } = sliderRange(props);
    const amount = (value: unknown) => write.line(withUnit(shown(value), props.unit));
    return `**${write.line(props.label)}:** ${amount(write.value())} (${amount(min)} to ${amount(max)})`;
  },
  Input: (props, write) => {
    const value = write.value();
    return `**${write.line(props.label)}:** ${value === null || value === "" ? "–" : write.line(value)}`;
  },
  Grid: stack,
  Panel: (props, write) => titled(props.title ? write.line(props.title) : "", write.children()),
  Details: (props, write) => titled(props.title ? write.line(props.title) : "", write.children()),
  Heading: (props, write) => `**${write.line(props.text)}**`,
  Text: plain,
  Button: (props, write) => {
    buttonSentence(props);
    return `[${write.line(props.label)}]`;
  },
  Badge: plain,
  List: (props, write) => list(props.items).filter((item) => item !== null).map((item, index) => {
    const mark = props.kind === "number" ? `${index + 1}. ` : LIST_MARKS[String(props.kind)] ?? "- ";
    return mark + write.line(item);
  }).join("\n"),
  Divider: () => "---",
  Code: (props) => fenced(props.code, String(props.language ?? "").replace(/[\s`]/g, "")),
  Stat: (props, write) => `**${write.line(props.label)}:** ${write.line(props.value)}${props.hint ? ` (${write.line(props.hint)})` : ""}`,
  Table: (props, write, moved) => {
    const columns = list(props.columns);
    return keptPlaces(fullRows(list(props.rows).filter(Array.isArray), (row: unknown[]) => row, columns.length, false), moved, false)
      .map(([name, ...values]: unknown[]) => `- **${write.line(name)}**${values
        .map((value, index) => ` · ${write.line(columns[index + 1])}: ${write.line(value)}`).join("")}`)
      .join("\n");
  },
  Compare: (props, write, moved) => {
    const options = list(props.options).map((option) => isRecord(option) ? option : {});
    const rows = keptPlaces(fullRows(list(props.rows).filter(isRecord), (row) => list(row.values), options.length, false), moved, false);
    return options.map((option, column) => {
      const notes = [option.pick === true && "my pick", option.note && write.line(option.note)].filter(Boolean).join(", ");
      const points = rows.map((row) => {
        const cell = verdict(list(row.values)[column]);
        return `\n- ${write.line(row.point)}: ${VERDICT_MARKS[cell.verdict]}${write.line(cell.text)}`;
      });
      return `**${write.line(option.name)}**${notes ? ` (${notes})` : ""}${points.join("")}`;
    }).join("\n\n");
  },
  BarChart: (props, write, moved) => {
    const labels = list(props.labels);
    const bars = chartBars(props, moved, false);
    const amount = (value: string) => write.line(withUnit(value, props.unit));
    const lines = labels.map((label, index) => {
      const bar = bars[index];
      const value = !bar ? "–" : amount(bar.low === undefined ? chartNumber(bar.high) : `${chartNumber(bar.low)}–${chartNumber(bar.high)}`);
      const text = `${write.line(label)}: ${value}`;
      return `- ${props.highlight === index ? `**${text}**` : text}`;
    }).join("\n");
    return typeof props.limit === "number" ? `${lines}\n\nLimit: ${amount(chartNumber(props.limit))}` : lines;
  },
  LineChart: (props, write, moved) => {
    const labels = list(props.labels);
    const unit = props.unit ? ` (${write.line(props.unit)})` : "";
    return chartLines(props, moved, false).map(({ name, values }) => `- **${write.line(name)}**${unit}: ${labels.map((label, index) => {
      const value = values[index];
      return `${write.line(label)} ${value === null ? "–" : write.line(lineNumber(value))}`;
    }).join(" · ")}`).join("\n");
  },
  Flow: (props, write, moved) => {
    const { nodes, links } = flowParts(props, moved);
    const names = new Map(nodes.map((node) => [node.id, node.label]));
    const parts = nodes.map((node) => `- **${write.line(node.label)}**${node.main ? " (main)" : ""}${node.detail ? `: ${write.line(node.detail)}` : ""}`);
    return [...parts, ...links.map((link) =>
      `- ${write.line(names.get(link.from))} → ${write.line(names.get(link.to))}${link.label ? `: ${write.line(link.label)}` : ""}`)].join("\n");
  },
  Diagram: (props) => fenced(props.mermaid, "mermaid"),
  Mockup: () => "A mockup. Open it in Mage.",
  Meter: (props, write) => {
    const amount = (value: unknown) => write.line(withUnit(shown(value), props.unit));
    return `**${write.line(props.label)}:** ${amount(props.value)} / ${amount(props.max)}`;
  },
  Timeline: (props, write) => list(props.items).filter(isRecord).map((step, index) => {
    const state = STEP_STATES.has(String(step.state)) ? String(step.state) : "next";
    const time = step.time ? `, ${write.line(step.time)}` : "";
    const detail = step.detail ? `: ${write.line(step.detail)}` : "";
    return `${index + 1}. **${write.line(step.title)}** (${state}${time})${detail}`;
  }).join("\n"),
};

/** The components that have a plain text. A test compares them with the catalog. */
export const plainTextComponents = Object.keys(texts);

const CONTROLS = new Set(["Tabs", "Choice", "Select", "Toggle", "Slider", "Input"]);

/** The tree for the start values, after each control corrected its value one time, as in the drawing. */
export function startValues(program: string) {
  const runtime = createRendererRuntime({ library: uiLibrary, callbacks: () => ({ onError: () => {} }) });
  runtime.mount();
  const { view } = runtime.render(program, false);
  // The store gets the start values only here.
  runtime.commit();
  const held = (value: unknown) => {
    const variable = boundVariable(value);
    return variable === undefined ? value : view.store.get(variable);
  };
  const corrected = new Set<string>();
  let changed = false;
  const correct = (element: ElementNode) => {
    const variable = boundVariable(element.props.value);
    const key = element.componentId ?? element.statementId ?? "";
    if (CONTROLS.has(element.typeName) && variable !== undefined && !corrected.has(key)) {
      try {
        const current = view.store.get(variable);
        const value = controlValue(element.typeName, element.props, current);
        if (!Object.is(current, value)) {
          corrected.add(key);
          view.store.set(variable, value);
          changed = true;
        }
      } catch {
        // A control that cannot draw is left out later.
      }
    }
    childElements(element).forEach(correct);
  };
  let root = runtime.render(program, false).tree.root;
  do {
    changed = false;
    if (root) correct(root);
    root = runtime.render(program, false).tree.root;
  } while (changed);
  const meta = runtime.getParseResult()?.meta;
  runtime.unmount();
  return { root, meta, held: (value: unknown) => held(value) };
}

function blockText({ code, closed }: VisualSource): string {
  // A finished reply, as the drawing reads a block that is not live.
  const block = drawableProgram(code, { live: false, closed });
  if (!block) return NOT_DRAWN;
  const { root, meta, held } = startValues(block.program);
  const parts = root ? countParts(root) : 0;
  if (!root || !parts) return NOT_DRAWN;
  const moved = movedPlaces(meta);
  let characters = 0;
  let failed = 0;
  /** Counts while the text is built, so that a long one stops early. */
  const line = (value: unknown) => {
    const text = shown(value).replace(/\s+/g, " ").trim();
    characters += text.length;
    if (characters > MAX_CHARACTERS) throw new TooLong();
    return text;
  };
  const elementText = (element: ElementNode): string => {
    const write: Write = {
      line,
      children: () => childElements(element).map(elementText).filter(Boolean).join("\n\n"),
      value: () => controlValue(element.typeName, element.props, held(element.props.value)),
    };
    try {
      return texts[element.typeName as UiComponentName](element.props, write, moved(element));
    } catch (error) {
      if (error instanceof TooLong) throw error;
      // The drawing leaves this component out for the same reason.
      failed++;
      return "";
    }
  };
  try {
    const text = elementText(root);
    if (failed >= parts) return NOT_DRAWN;
    const result = block.lost || failed || lostParts(meta) ? `${text}\n\n${PART_LOST}` : text;
    return result.length > MAX_CHARACTERS ? NOT_DRAWN : result;
  } catch (error) {
    if (error instanceof TooLong) return NOT_DRAWN;
    throw error;
  }
}

/** Whether the drawing shows only that it cannot draw this block. A block that loses a part can still be used. */
export const cannotBeDrawn = (source: VisualSource) => blockText(source) === NOT_DRAWN;

/** The text between the drawn blocks and the blocks, in order. */
function segments(text: string): (string | VisualSource)[] {
  const parts: (string | VisualSource)[] = [""];
  for (const token of new Lexer().lex(text)) {
    const visual = visualSource(token);
    if (visual) parts.push(visual, "");
    else parts[parts.length - 1] += token.raw;
  }
  return parts;
}

/** Puts one empty line between the parts. */
const joined = (parts: string[]) => parts
  .map((part) => part.replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "")).filter(Boolean).join("\n\n");

/** The same text, with each drawn block replaced by its plain Markdown. */
export function plainText(text: string): string {
  if (!text.includes("openui-lang")) return text;
  const parts = segments(text);
  if (parts.length === 1) return text;
  return joined(parts.map((part) => typeof part === "string" ? part : blockText(part)));
}

/** The text without its drawn blocks, for a short preview. Their plain text, when there is no other text. */
export function previewText(text: string): string {
  if (!text.includes("openui-lang")) return text;
  const parts = segments(text);
  if (parts.length === 1) return text;
  return joined(parts.filter((part) => typeof part === "string")) ||
    joined(parts.map((part) => typeof part === "string" ? "" : blockText(part)));
}

/** Whether the text ends with a fence that closed, so its last line cannot open a new one. */
function endsWithClosedFence(text: string) {
  const last = new Lexer().lex(text).at(-1);
  if (last?.type !== "code") return false;
  const [, fence] = last.raw.match(/^ {0,3}(`{3,}|~{3,})/) ?? [];
  return !!fence && new RegExp(`\n {0,3}${fence[0]}{${fence.length},}[ \\t]*\\n*$`).test(last.raw);
}

/**
 * `plainText` for a reply that is not finished. A block shows when its closing fence is there. Before that nothing of it
 * shows, and a last line that can still become the opening fence is held back.
 */
export function livePlainText(text: string): string {
  const held = endsWithClosedFence(text) ? text : withoutCutFence(text);
  if (!held.includes("openui-lang")) return held;
  const parts = segments(held);
  if (parts.length === 1) return held;
  return joined(parts.map((part) => typeof part === "string" ? part : part.closed ? blockText(part) : ""));
}
