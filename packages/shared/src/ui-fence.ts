/** Which Markdown fences are drawn blocks. No import of the catalog: the main web chunk holds this module. */
import type { Token } from "marked";

/** The source of one drawn block. `closed` says that the closing fence is there. */
export type VisualSource = { code: string; closed: boolean };

/** The drawn block of a top-level token. */
export function visualSource(token: Token): VisualSource | undefined {
  if (token.type !== "code" || token.lang?.trim().split(/\s+/)[0] !== "openui-lang") return;
  const opening = token.raw.match(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/);
  if (!opening) return;
  const body = token.raw.slice(opening[0].length);
  const fence = opening[1];
  const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`, "m").exec(body);
  // A cut closing fence is not source of the block.
  return closing ? { code: body.slice(0, closing.index), closed: true }
    : { code: body.replace(/(^|\n) {0,3}[`~]+[ \t]*$/, "$1"), closed: false };
}

/** A live text without a last line that can still become the opening fence of a drawn block, or that cuts a closing fence. */
export function withoutCutFence(text: string): string {
  const start = text.lastIndexOf("\n") + 1;
  const fence = text.slice(start).match(/^ {0,3}(`+|~+)[ \t]*(.*?)[ \t]*$/);
  if (!fence) return text;
  const [, marks, language] = fence;
  const cut = marks.length < 3 ? !language : "openui-lang".startsWith(language);
  return cut ? text.slice(0, start) : text;
}
