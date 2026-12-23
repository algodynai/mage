// @vitest-environment jsdom
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { renderMarkdown } from "../../lib/markdown";
import { AssistantText } from "./ChatBlocks";

const options = { copyCode: true, filesAsText: false };
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

function mount(initial: string) {
  const [text, setText] = createSignal(initial);
  dispose = render(() => <AssistantText class="answer" text={text()} options={{ copyCode: true }} />, document.body);
  return { element: document.querySelector<HTMLElement>(".answer")!, setText };
}

const documents = {
  "reference links that resolve later": "See [the docs][d] and [d].\n\nText with ![pic][p].\n\n[d]: https://example.com/a \"Title\"\n[p]: /pic.png\n\nEnd [d].",
  "a list that becomes loose": "Intro\n\n- one\n- two\n  - nested\n  - more\n\n- three\n\n  with a paragraph\n\n1. first\n2. second\n\ntail\n\n- [ ] open\n- [x] done\n",
  footnotes: "A claim[^1] and more[^note].\n\n[^1]: The source.\n[^note]: Another *source*\n    with a second line.\n\nEnd.",
  "code fences": "Before\n\n```ts\nconst a = `x`;\n\n\nif (a < 1) {}\n```\n\nbetween\n\n~~~\n```\n~~~\n\n    indented\n\n````md\n```js\nopen\n```\n````\n\n```\nnever closed\n\n# not a heading",
  "raw HTML": "<div class=\"a\">\n\nInside **bold**\n\n</div>\n\n<!-- comment\n\nstill -->\n\n<script>alert(1)</script>\n\n<details><summary>x</summary>\ntext\n</details>\n\n<b>inline</b> end\n\n<pre>\n\n  raw\n</pre>\n",
  "tables and setext headings": "Title\n===\n\n| a | b |\n|---|:-:|\n| 1 | `x|y` |\n| [l](https://e.com) | **z** |\n\nSub\n---\n\n> quote\nlazy\n>\n> - item\n\n***\n\nline\nbreak  \nhard\\\nend",
  "unsafe and media links": "[x](javascript:alert(1)) [](https://e.com/f.txt) <https://a.b> https://auto.link/x?a=1&b=2\n\n![r](https://other.example/i.png)\n\n![l](/i.png \"t\")\n\n&lt;b&gt; &amp; \u{1F98A}\r\n\r\nafter\ttab",
};

describe("AssistantText while an answer streams", () => {
  for (const [name, source] of Object.entries(documents)) {
    it(`shows the same as a full render after every character: ${name}`, () => {
      const { element, setText } = mount("");
      for (let end = 1; end <= source.length; end++) {
        setText(source.slice(0, end));
        const full = document.createElement("div");
        full.innerHTML = renderMarkdown(source.slice(0, end), options);
        expect(element.innerHTML).toBe(full.innerHTML);
      }
    });
  }

  it("follows a text that shrinks or changes in the middle", () => {
    const { element, setText } = mount("a\n\nb\n\nc");
    for (const text of ["a\n\nb\n\nc\n\nd", "a\n\nB\n\nc\n\nd", "a", "", "# x\n\ny"]) {
      setText(text);
      expect(element.innerHTML).toBe(renderMarkdown(text, options));
    }
  });

  it("keeps the selection and the copy button of finished blocks", () => {
    const { element, setText } = mount("First paragraph.");
    setText("First paragraph.\n\n```\ncode\n```\n\nLast");
    const paragraph = element.querySelector("p")!;
    const button = element.querySelector("button")!;
    getSelection()!.selectAllChildren(paragraph);
    button.querySelector("span")!.textContent = "Copied";
    setText("First paragraph.\n\n```\ncode\n```\n\nLast words grow.\n\nAnd more.");
    expect(element.querySelector("p")).toBe(paragraph);
    expect(getSelection()!.toString()).toBe("First paragraph.");
    expect(element.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("Copied");
    expect(element.textContent).toContain("Last words grow.");
  });
});
