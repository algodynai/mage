import { createMemo, createResource, createSignal, useContext, type Accessor, type Resource } from "solid-js";
import { dropCached, loadCached, peekCached, prefetchCached, putCached } from "../api/cache";
import { PageNavigationContext } from "../api/core";

/** One GET read: its cache key (from `gatewayKey`) and the request. */
export type CachedQuery<T> = { key: string; read: () => Promise<T> };

export function prefetch<T>(query: CachedQuery<T>): void {
  prefetchCached(query.key, query.read);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const rowId = (row: unknown) => isObject(row) ? row.id ?? row.key ?? row.name ?? row.url : undefined;

/**
 * Returns `next`, with each part that equals a part of `previous` replaced by the previous object. `<For>`
 * compares rows by reference, so a refresh then rebuilds only the rows that changed. For JSON values only.
 */
export function keepEqual<T>(previous: unknown, next: T): T {
  if (previous === next) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const byId = new Map(previous.map((row) => [rowId(row), row]));
    const rows = next.map((row, index) => {
      const id = rowId(row);
      return keepEqual(id === undefined ? previous[index] : byId.get(id), row);
    });
    return (rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows) as T;
  }
  if (isObject(previous) && isObject(next)) {
    const keys = Object.keys(next);
    const merged = Object.fromEntries(keys.map((key) => [key, keepEqual(previous[key], next[key])]));
    const same = keys.length === Object.keys(previous).length && keys.every((key) => key in previous && merged[key] === previous[key]);
    return (same ? previous : merged) as T;
  }
  return next;
}

/** The last answer of a plain resource. Reading a pending resource would replace the whole page with the shell's "Loading…". */
export function settled<T>(resource: Resource<T>): T | undefined {
  return resource.state === "ready" || resource.state === "refreshing" ? resource.latest : undefined;
}

/** The gateway says that the data is gone or that this viewer lost access to it. */
const isRefusal = (cause: unknown) => isObject(cause) && [401, 403, 404, 410].includes(cause.status as number);

/**
 * A GET read of a page. `data` holds the last known answer from the first frame on, also while a refresh runs
 * and after a refresh that failed. It never suspends, so a page keeps its frame and its rows. With `holdPage`, a page
 * that has nothing to show yet lets the shell keep the previous page while it navigates.
 */
export function createCachedRead<T>(source: Accessor<CachedQuery<T> | undefined | null | false>, options?: { holdPage?: boolean }) {
  const preparingPage = options?.holdPage ? useContext(PageNavigationContext) : undefined;
  const query = createMemo(() => source() || undefined, undefined, { equals: (a, b) => a?.key === b?.key });
  const [writes, setWrites] = createSignal(0);
  const [resource, { refetch }] = createResource(query, async ({ key, read }, info: { refetching: unknown }) => {
    try {
      await loadCached(key, typeof info.refetching === "function" ? info.refetching as () => Promise<T> : read);
    } catch (cause) {
      if (isRefusal(cause)) dropCached(key);
      throw cause;
    }
  });
  const data = createMemo<T | undefined>((previous) => {
    void resource.state;
    writes();
    const key = query()?.key;
    const value = key === undefined ? undefined : peekCached<T>(key);
    if (value === undefined && resource.state === "pending" && preparingPage?.()) resource();
    return value === undefined ? undefined : keepEqual(previous, value);
  });
  return {
    data,
    loading: () => resource.loading,
    /** The failure of the last read. `data` can still hold an older answer. */
    error: () => resource.error as unknown,
    /** Reads again, optionally with another request for the same data. It never joins an older read, which can predate a write. */
    async refetch(read?: () => Promise<T>) {
      const key = query()?.key;
      if (key === undefined) return;
      const known = peekCached<T>(key);
      if (known === undefined) dropCached(key);
      else putCached(key, known);
      await refetch(read ?? true);
    },
    /** Shows and caches a value at once. A read that is still in flight cannot replace it. */
    mutate(change: (current: T | undefined) => T | undefined) {
      const key = query()?.key;
      const next = key === undefined ? undefined : change(peekCached<T>(key));
      if (key === undefined || next === undefined) return;
      putCached(key, next);
      setWrites((count) => count + 1);
    },
  };
}
