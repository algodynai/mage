/**
 * The components that an agent can draw in a reply with an `openui-lang` block.
 *
 * Arguments go by position, and stored messages keep them. A new prop is optional and goes at the end.
 * Never reorder props. Never add a required prop.
 */
import { action, createLibrary, defineComponent, tagSchemaId } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod/v4";

const text = z.string();
const number = z.number();
const tone = z.enum(["neutral", "accent", "success", "warning", "danger"]);
const gap = z.enum(["xs", "s", "m", "l"]);
const children = z.array(z.any());
tagSchemaId(children, "Component[]");

/** The keys of each object are the order of the arguments. */
const components = {
  Stack: ["Flex container. Default: column, gap m", z.object({
    children,
    direction: z.enum(["column", "row"]).optional(),
    gap: gap.optional(),
    align: z.enum(["start", "center", "end", "stretch"]).optional(),
    justify: z.enum(["start", "center", "end", "between"]).optional(),
    wrap: z.boolean().optional(),
  })],
  Grid: ["Columns by relative width, e.g. [2,1] or [1,1,1]. One column when narrow", z.object({
    children, columns: z.array(number), gap: gap.optional(),
  })],
  Panel: ["Sets one group apart. Use only when spacing and a heading are not enough. Never nest", z.object({
    children, title: text.optional(), tone: z.enum(["outlined", "sunken", "accent"]).optional(),
  })],
  Heading: ["1 = title of the whole UI, 2 = section, 3 = group", z.object({
    text, level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  })],
  Text: ["Inline **bold** and `code` work", z.object({
    text,
    tone: z.enum(["default", "muted", "success", "warning", "danger"]).optional(),
    size: z.enum(["s", "m", "l"]).optional(),
  })],
  List: ["Short points", z.object({ items: z.array(text), kind: z.enum(["bullet", "number", "pro", "con"]).optional() })],
  Badge: ["Status word", z.object({ text, tone: tone.optional() })],
  Divider: ["Hairline", z.object({})],
  Code: ["Code block", z.object({ code: text, language: text.optional() })],
  Stat: ["One key number", z.object({
    label: text, value: z.union([text, number]), hint: text.optional(), tone: tone.optional(),
  })],
  Table: ["Exact values. highlightRow is a 0-based index", z.object({
    columns: z.array(text), rows: z.array(z.array(z.union([text, number]))), highlightRow: number.optional(),
  })],
  Compare: ["2-4 options side by side, one row per point, one value per option in the same order. pick = the one you recommend. Start a value with \"good: \" when it speaks for the option and with \"bad: \" when it speaks against it, e.g. \"good: 23 s\"", z.object({
    // A missing name must not drop the option: the values would move below another one.
    options: z.array(z.object({ name: text.default("–"), note: text.optional(), pick: z.boolean().optional() })),
    rows: z.array(z.object({ point: text, values: z.array(text) })),
  })],
  BarChart: ["Horizontal bars on one scale and one unit. unit is \"$\", \"%\" or one word. A value is a number, or [low, high] for a range. highlight = 0-based bar, limit = marked threshold", z.object({
    labels: z.array(text),
    values: z.array(z.union([number, z.array(number)])),
    unit: text.optional(),
    highlight: number.optional(),
    limit: number.optional(),
  })],
  Meter: ["Value against a maximum", z.object({
    label: text, value: number, max: number, unit: text.optional(), tone: tone.optional(),
  })],
  Timeline: ["Steps in order", z.object({
    items: z.array(z.object({
      title: text,
      detail: text.optional(),
      time: text.optional(),
      state: z.enum(["done", "current", "next", "failed"]).optional(),
    })),
  })],
  Details: ["Closed by default. For evidence that most people skip", z.object({ children, title: text })],
  Button: ["Answers in the chat. The action is one @ToAssistant(\"sentence\"); without it the label is sent", z.object({
    label: text, action: action().optional(), kind: z.enum(["primary", "secondary"]).optional(),
  })],
  // `reactive` marks the schema object itself, so each value needs its own schema.
  Tabs: ["Switches a value. Show other content depending on that value", z.object({
    items: z.array(z.object({ value: text, label: text })), value: reactive(z.string()),
  })],
  Choice: ["Pick one from cards", z.object({
    options: z.array(z.object({ value: text, label: text, description: text.optional(), recommended: z.boolean().optional() })),
    value: reactive(z.string()),
  })],
  Select: ["Pick one from a menu", z.object({
    label: text, options: z.array(z.object({ value: text, label: text })), value: reactive(z.string()),
  })],
  Toggle: ["On or off", z.object({ label: text, value: reactive(z.boolean()) })],
  Slider: ["Number in a range", z.object({
    label: text, min: number, max: number, value: reactive(z.number()), step: number.optional(), unit: text.optional(),
  })],
  Input: ["Free input. long = several lines", z.object({
    label: text,
    value: reactive(z.union([z.string(), z.number()])),
    placeholder: text.optional(),
    kind: z.enum(["text", "number", "date", "long"]).optional(),
  })],
  LineChart: ["Trend over time, 1-4 series", z.object({
    labels: z.array(text), series: z.array(z.object({ name: text, values: z.array(number) })), unit: text.optional(),
  })],
  Flow: ["Parts and what goes between them. Mage does the layout. main = the one part this is about. back = an answer that returns", z.object({
    nodes: z.array(z.object({ id: text, label: text, detail: text.optional(), main: z.boolean().optional() })),
    links: z.array(z.object({ from: text, to: text, label: text.optional(), back: z.boolean().optional() })),
  })],
  Diagram: ["Mermaid source, only for sequenceDiagram and stateDiagram-v2. For parts and links, use Flow", z.object({
    mermaid: text,
  })],
  Mockup: ["A real preview of a screen, or a small prototype people can click. HTML with inline CSS and inline JavaScript. No network, no storage, and links open nothing. The frame sets its own height. A phone is 260 px wide. CSS variables --canvas --surface --sunken --selected --line --ink --ink-muted --accent --on-accent --accent-wash are set. Never write another color", z.object({
    html: text, device: z.enum(["desktop", "phone"]).optional(),
  })],
} as const;

export type UiComponentName = keyof typeof components;

export const uiLibrary = createLibrary({
  root: "Stack",
  components: Object.entries(components).map(([name, [description, props]]) =>
    defineComponent({ name, description, props, component: null })),
});
