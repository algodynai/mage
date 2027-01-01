import { expect, it } from "vitest";
import { uiLibrary } from "./ui-catalog.js";

it("keeps the order of the arguments of all 26 components", () => {
  const order = Object.fromEntries(Object.entries(uiLibrary.toJSONSchema().$defs ?? {})
    .filter(([name, definition]) => name !== "Component[]" && "properties" in (definition as object))
    .map(([name, definition]) => [name, Object.keys((definition as { properties: object }).properties)]));
  expect(order).toEqual({
    Stack: ["children", "direction", "gap", "align", "justify", "wrap"],
    Grid: ["children", "columns", "gap"],
    Panel: ["children", "title", "tone"],
    Heading: ["text", "level"],
    Text: ["text", "tone", "size"],
    List: ["items", "kind"],
    Badge: ["text", "tone"],
    Divider: [],
    Code: ["code", "language"],
    Stat: ["label", "value", "hint", "tone"],
    Table: ["columns", "rows", "highlightRow"],
    Compare: ["options", "rows"],
    BarChart: ["labels", "values", "unit", "highlight", "limit"],
    Meter: ["label", "value", "max", "unit", "tone"],
    Timeline: ["items"],
    Button: ["label", "action", "kind"],
    Details: ["children", "title"],
    Tabs: ["items", "value"],
    Choice: ["options", "value"],
    Select: ["label", "options", "value"],
    Toggle: ["label", "value"],
    Slider: ["label", "min", "max", "value", "step", "unit"],
    Input: ["label", "value", "placeholder", "kind"],
    LineChart: ["labels", "series", "unit"],
    Flow: ["nodes", "links"],
    Diagram: ["mermaid"],
    Mockup: ["html", "device"],
  });
});
