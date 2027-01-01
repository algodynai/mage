/**
 * A mark says that a `Mockup` got its HTML and did not answer yet. A script that never ends freezes the page in
 * WebKit and Firefox, so the mark stays, and the next visit does not start that HTML again.
 * A page that the person leaves takes its marks with it: a frozen page cannot run this, so its marks stay.
 * Without `localStorage`, there is no mark.
 */

/** The mockups of this page that wait for their first answer. Their marks are not from an earlier visit. */
const waiting = new Map<string, number>();

function markKey(html: string): string {
  // FNV-1a, so that the mark does not store the HTML.
  let hash = 0x811c9dc5;
  for (let index = 0; index < html.length; index++) hash = Math.imul(hash ^ html.charCodeAt(index), 0x01000193);
  return `mage-mockup:${(hash >>> 0).toString(36)}:${html.length}`;
}

function store(use: (storage: Storage) => void) {
  try { use(localStorage); } catch { /* No storage, no mark. */ }
}

/** The page unloads. A mockup that it still starts here gets no time to answer. */
let leaving = false;
addEventListener("pagehide", () => {
  leaving = true;
  for (const key of waiting.keys()) store((storage) => storage.removeItem(key));
});
addEventListener("pageshow", () => { leaving = false; });

/** Whether this HTML did not answer on an earlier start. */
export function isMarked(html: string): boolean {
  const key = markKey(html);
  let marked = false;
  store((storage) => { marked = !waiting.has(key) && storage.getItem(key) !== null; });
  return marked;
}

export function removeMark(html: string) {
  store((storage) => storage.removeItem(markKey(html)));
}

/** Saves the mark. `answered` removes it, `gaveUp` keeps it, and `left` removes it when no other mockup waits. */
export function mark(html: string) {
  const key = markKey(html);
  if (!leaving) store((storage) => storage.setItem(key, "1"));
  waiting.set(key, (waiting.get(key) ?? 0) + 1);
  let open = true;
  const close = (remove: (others: number) => boolean) => {
    if (!open) return;
    open = false;
    const others = waiting.get(key)! - 1;
    if (others) waiting.set(key, others);
    else waiting.delete(key);
    if (remove(others)) removeMark(html);
  };
  return {
    answered: () => close(() => true),
    gaveUp: () => close(() => false),
    left: () => close((others) => !others),
  };
}
