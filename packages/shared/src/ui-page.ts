/** Which blocks are a page to decide on. The chat and Open loops use the same rule. */
import type { ElementNode } from "@openuidev/lang-core";
import { createRendererRuntime } from "@openuidev/lang-core/runtime";
import { Lexer } from "marked";
import { startValues } from "./plain-text.js";
import type { AnswerValues } from "./types.js";
import { childElements, drawableProgram } from "./ui-block.js";
import { uiLibrary } from "./ui-catalog.js";
import { visualSource } from "./ui-fence.js";
import { buttonSentence } from "./ui-values.js";

/** Whether a drawn tree has a button that can answer. */
function showsButton(element: ElementNode): boolean {
  if (element.typeName !== "Button") return childElements(element).some(showsButton);
  try {
    buttonSentence(element.props);
    return true;
  } catch {
    return false;
  }
}

/** Whether a drawable program has a button that can answer, with these values of its variables. */
export function hasButton(program: string, values: AnswerValues): boolean {
  const runtime = createRendererRuntime({ library: uiLibrary, callbacks: () => ({ onError: () => {} }), initialState: () => values });
  runtime.mount();
  runtime.render(program, false);
  runtime.commit();
  const root = runtime.render(program, false).tree.root;
  runtime.unmount();
  return !!root && showsButton(root);
}

/** Whether a finished reply has a block that the chat draws with such a button, before the person changes anything. */
export function hasPage(text: string): boolean {
  if (!text.includes("openui-lang")) return false;
  return new Lexer().lex(text).some((token) => {
    const visual = visualSource(token);
    const block = visual && drawableProgram(visual.code, { live: false, closed: visual.closed });
    const root = block && startValues(block.program).root;
    return !!root && showsButton(root);
  });
}
