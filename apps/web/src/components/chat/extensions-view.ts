import { batch, createSignal } from "solid-js";
import type { OAuthResult } from "../../lib/oauth-return";

export type ExtensionsTab = "extensions" | "connections";
/** `adding` is the name of an extension that the user adds from the list. */
export type SettingsKind = "extension" | "mcp";
/** A nested view of the panel that is not the settings of one item. The address does not hold it. */
export type ExtensionsPage = "add" | "catalog";
/** `id` of an MCP server is its name. */
export type ExtensionSettings = { kind: SettingsKind; id: string; from: ExtensionsTab; adding?: string };

/**
 * What the Extensions panel shows: its tab, the open settings or page, and unsaved edits. The panel definition reads
 * it for the header and the discard prompt, so it lives outside the panel content.
 */
export function createExtensionsView() {
  const [tab, setTab] = createSignal<ExtensionsTab>("extensions");
  const [settings, setSettings] = createSignal<ExtensionSettings>();
  const [page, setPage] = createSignal<ExtensionsPage>();
  const [dirty, setDirty] = createSignal(false);
  // Where the user was in the list, to return there.
  let place: { row: string; scrollTop: number } | undefined;
  let result: OAuthResult | undefined;
  // The flag drops first: the address changes next, and a dirty panel would ask a second time.
  const close = () => { setDirty(false); batch(() => { setSettings(undefined); setPage(undefined); }); };
  const open = (id: string, options: { kind?: SettingsKind; row?: string; scrollTop?: number; adding?: string; result?: OAuthResult } = {}) => {
    setDirty(false);
    const kind = options.kind ?? "extension";
    place = { row: options.row ?? `${kind}:${id}`, scrollTop: options.scrollTop ?? 0 };
    result = options.result;
    batch(() => { setPage(undefined); setSettings({ kind, id, from: tab(), adding: options.adding }); });
  };
  /** Back returns to the button that opened the page, marked `data-row="view:<page>"`. */
  const openPage = (next: ExtensionsPage, scrollTop = 0) => {
    setDirty(false);
    place = { row: `view:${next}`, scrollTop };
    batch(() => { setSettings(undefined); setPage(next); });
  };

  return {
    tab, setTab, settings, page, dirty, setDirty, open, openPage, close,
    /** The open item is gone: back to the list, with no row to return to. */
    removed: () => { if (place) place = { ...place, row: "" }; close(); },
    /** The panel closed: it shows the list the next time. */
    reset: () => { close(); place = undefined; result = undefined; },
    /** The sign-in result of a link, shown once. */
    takeResult: () => { const taken = result; result = undefined; return taken; },
    takePlace: () => { const taken = place; place = undefined; return taken; },
    back: () => {
      const current = settings();
      // Pages open from the Extensions tab only.
      if (!current) return page() && { label: "Extensions", run: close };
      return { label: current.from === "connections" ? "Connections" : "Extensions", run: close };
    },
  };
}

export type ExtensionsView = ReturnType<typeof createExtensionsView>;
