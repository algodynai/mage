import { describe, expect, it } from "vitest";
import { buttonMessage } from "./testing/button.fixture.js";
import { hasPage } from "./ui-page.js";

const block = (source: string) => "```openui-lang\n" + source + "\n```";
/** The slider goes from 2 to 9, so the chat starts at 9 and not at 70. */
const corrected = (condition: string) => block(
  `root = Stack([count, next])\n$n = 70\ncount = Slider("Number", 2, 9, $n)\nnext = ${condition} ? Button("Go") : Text("Wait")`);

describe("a text with a page", () => {
  it.each([
    ["a block with buttons and text around it", buttonMessage],
    ["a button without an action", block('root = Button("Yes")')],
    ["a button whose sentence is empty at the start",
      block('root = Stack([name, send])\n$name = ""\nname = Input("Name", $name)\nsend = Button("Send", @ToAssistant($name))')],
    ["a button that shows after a control corrects its start value", corrected("$n < 10")],
    ["a second block with a button", block('root = Text("Facts")') + "\n\n" + block('root = Button("Yes")')],
  ])("has one: %s", (_, text) => {
    expect(hasPage(text)).toBe(true);
  });

  it.each([
    ["a text without a block", "Which gate should open?"],
    ["a button that goes after a control corrects its start value", corrected("$n > 10")],
    ["a block without a button", block('root = Text("Two gates")')],
    ["a button with another action", block('root = Button("Go", @Set($a, 1))')],
    ["a broken block", block('root = Stack([send]\nsend = Button("Yes'  )],
    ["a block in a quote", '> ```openui-lang\n> root = Button("Yes")\n> ```'],
    ["a block in a list", '- Example:\n\n  ```openui-lang\n  root = Button("Yes")\n  ```'],
    ["a code block of another language", '```ts\nroot = Button("Yes")\n```'],
  ])("has none: %s", (_, text) => {
    expect(hasPage(text)).toBe(false);
  });
});
