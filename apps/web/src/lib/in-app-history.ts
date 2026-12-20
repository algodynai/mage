import type { Navigator } from "@solidjs/router";

type BrowserNavigation = {
  currentEntry: Pick<NavigationHistoryEntry, "index"> | null;
  entries: () => readonly Pick<NavigationHistoryEntry, "sameDocument">[];
};

// Older browsers fall back to the router’s history depth at entry to the app.
const firstDepth = typeof window === "undefined" ? 0 : (window.history.state?._depth as number | undefined) ?? 0;

/** True when an earlier page of this app is in the history of the tab. */
function hasPreviousAppPage(): boolean {
  const navigation = (window as Window & { navigation?: BrowserNavigation }).navigation;
  if (navigation?.currentEntry) {
    // The browser can cap history.length, leaving two different entries with the same router depth.
    return navigation.entries()[navigation.currentEntry.index - 1]?.sameDocument === true;
  }
  const depth = (window.history.state?._depth as number | undefined) ?? 0;
  return depth > firstDepth;
}

/** Back to the previous app page, or to `fallback` when this page was opened directly. */
export function goBack(navigate: Navigator, fallback: string) {
  if (hasPreviousAppPage()) navigate(-1);
  else navigate(fallback);
}
