/* What the palette knows about a result, and in which order results show. The palette has no code for a type. */
import type { SidebarFace } from "../sidebar/items";

/** The fields are read where they show, so a getter keeps its row current. */
export type PaletteResult = {
  readonly key: string;
  readonly name: string;
  readonly face: SidebarFace;
  /** The full face of a main chat, not the small one. */
  readonly large: boolean;
  readonly what: string;
  /** The linked gateway that the row names. */
  readonly gateway?: string;
  readonly unread: boolean;
  readonly needsYou: boolean;
  /** The time of the last message. Absent without a message. */
  readonly at?: number;
  /** The agent or room of a thread. The name of it also finds the thread. */
  readonly owner?: string;
  /** Its name matches come before the other ones. */
  readonly first: boolean;
  /** It is the chat on the screen. */
  readonly open: boolean;
  readonly href: string;
  readonly title?: string;
  readonly onClick?: (event: MouseEvent) => void;
};

/** One type of result, or more. A new type is one more source. */
export type ResultSource = {
  results: () => PaletteResult[];
  /** Its results show only when the person types, for example a command. */
  typedOnly?: boolean;
};

const newestFirst = (a: PaletteResult, b: PaletteResult) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || 0;

export const recentResults = (sources: ResultSource[]) => sources
  .flatMap((source) => source.typedOnly ? [] : source.results())
  .filter((result) => !result.open)
  .sort(newestFirst);

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** A word matches the start of a word of the text. From 3 letters it also matches inside a word. */
function matches(text: string, query: string[]) {
  const lower = text.toLowerCase();
  const parts = lower.split(/[^\p{L}\p{N}]+/u);
  return query.every((word) => parts.some((part) => part.startsWith(word)) || (word.length > 2 && lower.includes(word)));
}

export function goToResults(sources: ResultSource[], query: string): PaletteResult[] {
  const wanted = words(query);
  if (!wanted.length) return [];
  const step = (result: PaletteResult) => matches(result.name, wanted) ? (result.first ? 0 : 1)
    : result.owner !== undefined && matches(`${result.name} ${result.owner}`, wanted) ? 2 : undefined;
  return sources.flatMap((source) => source.results())
    .flatMap((result) => { const rank = step(result); return rank === undefined ? [] : [{ rank, result }]; })
    .sort((a, b) => a.rank - b.rank || newestFirst(a.result, b.result))
    .map(({ result }) => result);
}
