import { roomMentions, roomMentionTokens } from "./room-mentions.js";

/** Markdown that shows a mention but asks nobody: code, quotes and links. */
const SILENT = [
  /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g,
  /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\](?:\([^)\n]*\)|\[[^\]\n]*\])/g,
  /<[a-z][a-z0-9+.-]*:[^>\s]*>|(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>]+/gi,
];

const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
/** A backtick fence has no backtick after it. */
const FENCE = /^(?:`{3,}(?=[^`]*$)|~{3,})/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
const RULE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const startsBlock = (rest: string) => [">", FENCE, HEADING, RULE, LIST_MARKER]
  .some((block) => typeof block === "string" ? rest.startsWith(block) : block.test(rest));
const width = (space: string) => space.replace(/\t/g, "    ").length;

/**
 * Blanks quotes and code blocks, by the block rules of Markdown: code is indented four columns past its list
 * item, outside a paragraph, and a quoted paragraph goes on over the next lines, also without ">".
 */
function withoutSilentLines(text: string): string {
  /** The columns where the content of the open list items starts. */
  const lists: number[] = [];
  let paragraph = false;
  let quoted = false;
  /** The open code fence, and the column where the content of its container starts. */
  let fence: { marks: string; column: number } | undefined;
  return text.split("\n").map((line) => {
    const silent = " ".repeat(line.length);
    let rest = line.trimStart();
    if (fence) {
      const indented = width(line.slice(0, line.length - rest.length)) - fence.column >= 4;
      if (!indented && rest.trimEnd().startsWith(fence.marks) && !rest.trimEnd().replaceAll(fence.marks[0]!, "")) fence = undefined;
      return silent;
    }
    if (!rest) {
      paragraph = quoted = false;
      return line;
    }
    let indent = width(line.slice(0, line.length - rest.length));
    const base = () => [...lists].reverse().find((column) => column <= indent) ?? 0;
    if (paragraph && (indent - base() >= 4 || !startsBlock(rest))) return quoted ? silent : line;
    while (lists.length && lists.at(-1)! > indent) lists.pop();
    paragraph = quoted = false;
    if (indent - base() >= 4) return silent;
    for (let marker = LIST_MARKER.exec(rest); marker && !RULE.test(rest); marker = LIST_MARKER.exec(rest)) {
      const bullet = marker[0].trimEnd();
      const gap = width(marker[0].slice(bullet.length));
      rest = rest.slice(marker[0].length);
      indent += bullet.length + (rest && gap <= 4 ? gap : 1);
      lists.push(indent);
      // Content that starts more than four columns behind its marker is code.
      if (rest && gap > 4) return silent;
    }
    if (rest.startsWith(">")) {
      const content = rest.replace(/^(?:>[ \t]?)+/, "");
      paragraph = quoted = !!content.trim() && !/^ {4}/.test(content) && !FENCE.test(content);
      return silent;
    }
    const marks = FENCE.exec(rest)?.[0];
    fence = marks ? { marks, column: lists.at(-1) ?? 0 } : undefined;
    paragraph = !!rest && !fence && !HEADING.test(rest) && !RULE.test(rest);
    return fence ? silent : line;
  }).join("\n");
}

/** `[label]: url`, also in a quote or a list. */
const DEFINITION = /^[ \t]*(?:(?:>|[-+*]|\d+[.)])[ \t]*)*\[([^\]\n]+)\]:[ \t]*\S.*$/gm;
const labelOf = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/** Blanks reference link definitions, and the `[label]` links that they make. */
function withoutReferenceLinks(spoken: string, source: string): string {
  const labels = new Set([...source.matchAll(DEFINITION)].map((match) => labelOf(match[1]!)));
  if (!labels.size) return spoken;
  const blank = (match: string) => " ".repeat(match.length);
  return spoken.replace(DEFINITION, blank)
    .replace(/\[([^[\]\n]+)\]/g, (match, label: string) => labels.has(labelOf(label)) ? blank(match) : match);
}

/** The text with its silent parts replaced by spaces, so that each index stays. */
function spokenText(text: string): string {
  const spoken = SILENT.reduce((rest, pattern) => rest.replace(pattern, (match) => match.replace(/[^\n]/g, " ")), withoutSilentLines(text));
  return withoutReferenceLinks(spoken, text);
}

/** The mentions in a message of an agent, with their positions. The pills use the same function. */
export function agentRoomMentionTokens(text: string, agentIds: readonly string[]) {
  return roomMentionTokens(spokenText(text), agentIds);
}

export function agentRoomMentions(text: string, agentIds: readonly string[]): string[] {
  return roomMentions(spokenText(text), agentIds);
}
