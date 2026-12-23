import { createSignal, getOwner, onCleanup, runWithOwner } from "solid-js";

/**
 * Last-known answers of GET reads, in memory only.
 *
 * A page shows `peekCached` at once and brings it up to date with `loadCached`, so a return visit
 * never waits for the network. A write must call `putCached` or `dropCached`: that also stops an
 * older read that is still in flight from putting its answer back.
 */
type Entry = { value?: unknown; at: number; version: number; flight?: Promise<unknown> };

const LIMIT = 200;
const entries = new Map<string, Entry>();

let viewer: string | undefined;

/** Two people can use one tab after a sign-out. A new viewer starts with an empty cache. */
export function setCacheViewer(id: string | undefined): void {
  // Reads that started before the first answer belong to the same viewer.
  if (viewer !== undefined && viewer !== id) clearCached();
  viewer = id;
}

function entryFor(key: string): Entry {
  const entry = entries.get(key) ?? { at: 0, version: 0 };
  entries.delete(key);
  entries.set(key, entry);
  for (const [oldest, { flight }] of entries) {
    if (entries.size <= LIMIT) break;
    if (!flight) entries.delete(oldest);
  }
  return entry;
}

export function peekCached<T>(key: string): T | undefined {
  return entries.get(key)?.value as T | undefined;
}

const watchers = new Map<string, { track: () => void; changed: () => void; count: number }>();

/**
 * `peekCached` for a computation: it runs again when anybody stores another answer. A dropped answer does
 * not run it, so a page keeps its content until the new answer arrives.
 */
export function watchCached<T>(key: string): T | undefined {
  let watcher = watchers.get(key);
  if (!watcher) {
    const [track, changed] = createSignal(undefined, { equals: false });
    watchers.set(key, watcher = { track, changed, count: 0 });
  }
  const current = watcher;
  current.track();
  current.count += 1;
  onCleanup(() => {
    current.count -= 1;
    if (!current.count && watchers.get(key) === current) watchers.delete(key);
  });
  return peekCached(key);
}

function store(key: string, entry: Entry, value: unknown): void {
  const same = entry.value === value;
  entry.value = value;
  entry.at = Date.now();
  if (!same) watchers.get(key)?.changed();
}

/**
 * Reads `key`, and shares the request with every caller that asks at the same time.
 * An answer younger than `maxAge` milliseconds is used without a request.
 */
export function loadCached<T>(key: string, read: () => Promise<T>, maxAge = 0): Promise<T> {
  const entry = entryFor(key);
  if (entry.value !== undefined && maxAge > 0 && Date.now() - entry.at < maxAge) {
    return Promise.resolve(entry.value as T);
  }
  if (!entry.flight) {
    const { version } = entry;
    // Without an owner the read outlives the page that started it (see apiFetch).
    const flight = Promise.resolve(runWithOwner(null, read) as Promise<T>).then((value) => {
      if (entry.version === version) store(key, entry, value);
      return value;
    }).finally(() => {
      if (entry.flight === flight) entry.flight = undefined;
    });
    entry.flight = flight;
  }
  return untilDisposed(entry.flight as Promise<T>);
}

/** A disposed page must settle its reads, or they hold up the transition to the next page. */
function untilDisposed<T>(flight: Promise<T>): Promise<T> {
  if (!getOwner()) return flight;
  return new Promise<T>((resolve, reject) => {
    onCleanup(() => reject(new DOMException("The page was closed", "AbortError")));
    flight.then(resolve, reject);
  });
}

/** Starts a read that a later `loadCached` or `peekCached` can use. Failures stay silent. */
export function prefetchCached<T>(key: string, read: () => Promise<T>, maxAge = 5_000): void {
  void runWithOwner(null, () => loadCached(key, read, maxAge))?.catch(() => undefined);
}

export function putCached<T>(key: string, value: T): void {
  const entry = entryFor(key);
  entry.version += 1;
  entry.flight = undefined;
  store(key, entry, value);
}

/** Forgets one key. Agent IDs have no end mark, so the prefix `agent:main` also matches `agent:main@studio`. */
export function dropCachedKey(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.version += 1;
  entries.delete(key);
}

/** Forgets every key that starts with `prefix`. */
export function dropCached(prefix: string): void {
  for (const [key, entry] of entries) {
    if (!key.startsWith(prefix)) continue;
    entry.version += 1;
    entries.delete(key);
  }
}

/** Forgets every answer, except the one of `keep`. */
export function clearCached(keep?: string): void {
  for (const [key, entry] of entries) {
    if (key === keep) continue;
    entry.version += 1;
    entries.delete(key);
  }
}
