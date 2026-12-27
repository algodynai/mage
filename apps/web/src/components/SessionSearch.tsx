import { createEffect, createSignal, lazy, onCleanup, Show, Suspense } from "solid-js";
import { useLocation } from "@solidjs/router";
import { stripBase } from "../lib/path";

const LazySearchPalette = lazy(async () => ({ default: (await import("./SearchPalette")).SearchPalette }));

const [searchOpen, setSearchOpen] = createSignal(false);

export function openSessionSearch() {
  setSearchOpen(true);
}

export function SessionSearch() {
  const location = useLocation();
  createEffect(() => {
    if (stripBase(location.pathname).startsWith("/login")) {
      setSearchOpen(false);
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (searchOpen() && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSearchOpen(false);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        openSessionSearch();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    onCleanup(() => window.removeEventListener("keydown", handleKey, true));
  });
  onCleanup(() => setSearchOpen(false));

  return (
    <Show when={searchOpen()}>
      <Suspense>
        <LazySearchPalette onClose={() => setSearchOpen(false)} />
      </Suspense>
    </Show>
  );
}
