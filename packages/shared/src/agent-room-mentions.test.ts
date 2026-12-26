import { expect, it } from "vitest";
import { agentRoomMentions } from "./index.js";

const room = ["pom", "lode", "Jony", "Gordon@Mac-Studio"];

it.each([
  ["plain mentions, once each", "@Jony and @lode: @jony, go.", ["Jony", "lode"]],
  ["a borrowed agent by its short ID", "Ask @gordon.", ["Gordon@Mac-Studio"]],
  ["an agent that is not in the room", "@nova and @Jonyx and me@lode.dev", []],
  ["a fenced code block", "```\n@Jony\n```\nand\n~~~ts\n@lode\n~~~\n@pom", ["pom"]],
  ["an unclosed fence", "text\n```\n@Jony", []],
  ["inline code", "Type `@Jony` or ``a ` @lode`` then @pom", ["pom"]],
  ["quotes", "> @Jony said\n  > @lode\n\n@pom", ["pom"]],
  ["an indented code block", "Run this:\n\n    ask @Jony\n\n\t@lode\nthen @pom", ["pom"]],
  ["an indented line that goes on a paragraph or a list", "Tasks\n    @Jony\n\n- one\n\n    @lode", ["Jony", "lode"]],
  ["a quote that goes on without >", "> said\n@Jony\n\n@pom\n> x\n- @lode", ["pom", "lode"]],
  ["links", "[@Jony](https://x.test/@lode) <https://x.test/@pom> https://x.test/@Jony www.x.test/@lode", []],
  ["a quote in a list item", "- > @Jony\n1. > @lode\n- @pom", ["pom"]],
  ["a link with brackets in its text", "[see [@Jony] here](https://example.com)", []],
  ["a fenced code block in a list item", "- ~~~\n  @jony\n  ~~~\n1. ```\n   @lode\n   ```\n\n@pom", ["pom"]],
  ["reference links", "[@jony], [see @lode][ref] and [@gordon][] then @pom\n\n[@Jony]: https://example.com\n[ref]: https://example.com\n> [@gordon]: https://example.com", ["pom"]],
  ["brackets without a link definition", "[@jony] go", ["Jony"]],
  ["text next to a link", "[docs](https://x.test) @pom", ["pom"]],
  ["indented code inside a list", "- text\n\n      @jony\n- more\n\n      @lode\n\n@pom", ["pom"]],
  ["indented code after a heading", "# Heading\n    @jony", []],
  ["a quote that goes on with bold text", "> quote\n**ask @jony**\n\n> # Plan\n@lode\n\n@pom", ["pom"]],
  ["a fence line with text behind it, which does not close the fence", "~~~\n~~~example\n@jony\n~~~\n@pom", ["pom"]],
  ["a closing fence indented four columns, which does not close the fence", "~~~\n    ~~~\n@jony\n~~~", []],
  ["the same in a list item, counted from its content", "- ~~~\n      ~~~\n  @jony\n  ~~~\n- ```\n     ```\n@pom", ["pom"]],
])("finds %s", (_name, text, expected) => {
  expect(agentRoomMentions(text, room)).toEqual(expected);
});
