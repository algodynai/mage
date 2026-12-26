export type ConversationView = "outline" | "timeline";
const storageKey = "mage:conversation-view";

/** The choice of this browser. The default is Outline. */
export function storedConversationView(): ConversationView {
  try { return window.localStorage.getItem(storageKey) === "timeline" ? "timeline" : "outline"; }
  catch { return "outline"; }
}

export function storeConversationView(view: ConversationView) {
  try { window.localStorage.setItem(storageKey, view); } catch { /* This page keeps the choice. */ }
}
