import { createSignal } from "solid-js";
import type { OAuthResult } from "../../lib/oauth-return";

export type ExtensionsTab = "extensions" | "connections";
/** `adding` is the name of an extension that the user adds from the list. */
export type SettingsKind = "extension" | "mcp";
/** `id` of an MCP server is its name. */
export type ExtensionSettings = { kind: SettingsKind; id: string; from: ExtensionsTab; adding?: string };

/**
 * What the Extensions panel shows: its tab, the open settings, and unsaved edits. The panel definition reads
 * it for the header and the discard prompt, so it lives outside the panel content.
 */
export function createExtensionsView() {
  const [tab, setTab] = createSignal<ExtensionsTab>("extensions");
  const [settings, setSettings] = createSignal<ExtensionSettings>();
  const [dirty, setDirty] = createSignal(false);
  // Where the user was in the list, to return there.
  let place: { row: string; scrollTop: number } | undefined;
  let result: OAuthResult | undefined;
  // The flag drops first: the address changes next, and a dirty panel would ask a second time.
  const close = () => { setDirty(false); setSettings(undefined); };
  const open = (id: string, options: { kind?: SettingsKind; row?: string; scrollTop?: number; adding?: string; result?: OAuthResult } = {}) => {
    setDirty(false);
    const kind = options.kind ?? "extension";
    place = { row: options.row ?? `${kind}:${id}`, scrollTop: options.scrollTop ?? 0 };
    result = options.result;
    setSettings({ kind, id, from: tab(), adding: options.adding });
  };

  return {
    tab, setTab, settings, dirty, setDirty, open, close,
    /** The open item is gone: back to the list, with no row to return to. */
    removed: () => { if (place) place = { ...place, row: "" }; close(); },
    /** The panel closed: it shows the list the next time. */
    reset: () => { close(); place = undefined; result = undefined; },
    /** The sign-in result of a link, shown once. */
    takeResult: () => { const taken = result; result = undefined; return taken; },
    takePlace: () => { const taken = place; place = undefined; return taken; },
    back: () => {
      const current = settings();
      return current && { label: current.from === "connections" ? "Connections" : "Extensions", run: close };
    },
  };
}

export type ExtensionsView = ReturnType<typeof createExtensionsView>;
