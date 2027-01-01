// The result of project_history: one page of a project's chat, small enough for the model.
import type { PrivateThreadHistory } from "@mage/shared";
import type { Project } from "./store.js";
import { shownText } from "./tasks.js";

/** The limit of one full message in session_history. */
const MAX_TEXT = 8_000;
const MAX_TOOL_TEXT = 300;
/** Below the 50 KB at which the harness cuts a text result. */
const MAX_BYTES = 40_000;

type Message = PrivateThreadHistory["messages"][number];

const cutText = (text: string, at: number) => text.length > at ? `${text.slice(0, at)}… [truncated at ${at} chars]` : text;

function shownMessage({ toolCalls, ...message }: Message, paths: boolean) {
  // Checked before the cut. A JSON text has a letter of an escape before a path on a new line.
  const cut = (value: string) => {
    const spaced = value.replace(/\\[nrt]/g, " ");
    const hidden = shownText(spaced, paths);
    const shown = hidden === spaced ? value : hidden;
    return shown.length > MAX_TOOL_TEXT ? shown.slice(0, MAX_TOOL_TEXT) + "…" : shown;
  };
  return {
    ...message,
    text: cutText(message.text, MAX_TEXT),
    ...(toolCalls && { toolCalls: toolCalls.map(({ name, status, arguments: args, result }) => ({
      name, status, arguments: cut(JSON.stringify(args ?? {})), ...(result && { result: cut(result.text) }),
    })) }),
  };
}

/**
 * The newest messages of the page that fit, at least one. `before` reads the rest.
 * `paths` is false for a person who cannot choose a folder: it filters the tool details, not the message texts.
 */
export function historyResult({ id, title, status }: Project, page: PrivateThreadHistory, paths: boolean) {
  const messages = page.messages.map((message) => shownMessage(message, paths));
  const result = (from: number) => ({
    project: { id, title, status },
    messages: messages.slice(from),
    ...((from > 0 ? messages[from]!.id : page.before) && { before: from > 0 ? messages[from]!.id : page.before }),
  });
  const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) < MAX_BYTES;
  let from = Math.max(0, messages.length - 1);
  while (from > 0 && fits(result(from - 1))) from--;
  const fitted = result(from);
  if (fits(fitted)) return fitted;
  // One message is too big by itself: leave out its last tool calls, then cut its text.
  const [only] = fitted.messages;
  const calls = only?.toolCalls;
  if (calls) {
    let omitted = 0;
    do {
      omitted++;
      fitted.messages[0] = { ...only, toolCalls: calls.slice(0, -omitted), omittedToolCalls: omitted } as typeof only;
    } while (omitted < calls.length && !fits(fitted));
  }
  // JSON can take six bytes for one character, so only the serialized size tells how much text fits.
  const shown = fitted.messages[0]!;
  const full = page.messages.at(-1)!.text;
  let length = Math.min(full.length, MAX_TEXT);
  while (length > 0 && !fits(fitted)) {
    length = Math.floor(length * 0.9);
    fitted.messages[0] = { ...shown, text: cutText(full, length) };
  }
  return fitted;
}
