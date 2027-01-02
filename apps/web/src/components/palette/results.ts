/* What the palette knows about a result, and in which order results show. The palette has no code for a type. */
import { matchesName, nameWords } from "@mage/shared/name-match";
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
  /** A closed thread or an archived item. It comes after the active name matches. */
  readonly closed?: boolean;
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

export function goToResults(sources: ResultSource[], query: string): PaletteResult[] {
  const wanted = nameWords(query);
  if (!wanted.length) return [];
  const step = (result: PaletteResult) => matchesName(result.name, wanted) ? (result.first ? 0 : 1)
    : result.owner !== undefined && matchesName(`${result.name} ${result.owner}`, wanted) ? 2 : undefined;
  return sources.flatMap((source) => source.results())
    .flatMap((result) => { const rank = step(result); return rank === undefined ? [] : [{ rank, result }]; })
    .sort((a, b) => a.rank - b.rank || Number(!!a.result.closed) - Number(!!b.result.closed) || newestFirst(a.result, b.result))
    .map(({ result }) => result);
}
