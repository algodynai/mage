/* The result sources of the palette. A new type of result is one more entry here. */
import { useLocation } from "@solidjs/router";
import { mainChatReadingAgentId, stripBase } from "../../lib/path";
import { searchTime } from "../../lib/search-time";
import { screenConversation } from "../../lib/unread";
import { sidebarSources } from "../sidebar/sources";
import { closedResults, type ClosedRow } from "./closed-results";
import type { ResultSource } from "./results";
import { sidebarResults } from "./sidebar-results";

/** `onSelect` runs when a result opens, and closes the palette. `closed` has the closed chats of the search answer. */
export function createResultSources(
  location: ReturnType<typeof useLocation>, onSelect: () => void, closed: () => ClosedRow[],
): ResultSource[] {
  const sidebar = sidebarResults(sidebarSources({
    get selectedPath() { return stripBase(location.pathname); },
    // An older session or a run of an agent is not its main chat.
    get selectedId() { return mainChatReadingAgentId(location.pathname, location.search); },
    get screen() { return screenConversation(location.pathname, location.search); },
    visible: true,
    get now() { return Date.now(); },
    relativeTime: (timestamp) => searchTime(timestamp).label,
    onSelect,
    tabsOff: true,
  }));
  return [...sidebar, closedResults(closed, () => sidebar.flatMap((source) => source.results()), onSelect)];
}
