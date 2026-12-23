import { gatewayKey, type GatewayName } from "../api/gateway";
import { peekCached, putCached } from "../api/cache";
import { batch, createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { keepEqual } from "../lib/cached-read";

/**
 * What the sections of one Pairings list (one gateway) share. Each section reports into it, and the page reads one
 * answer: whether a removal runs (it locks every Unpair and Unlink of the list), whether a section is still on its
 * first read, and one Retry for the sections whose list could not be read.
 */
export function createPairingGroup() {
  const [removing, setRemoving] = createSignal<symbol[]>([]);
  const [reading, setReading] = createSignal<symbol[]>([]);
  const [failures, setFailures] = createSignal<{ id: symbol; retry: () => void }[]>([]);
  const toggle = (id: symbol, on: boolean) => (list: symbol[]) =>
    on ? (list.includes(id) ? list : [...list, id]) : list.filter((item) => item !== id);
  return {
    removing: () => removing().length > 0,
    reading: () => reading().length > 0,
    /** One Retry that reads again every list that failed, or `undefined` when none failed. */
    loadFailure: () => failures().length ? () => failures().forEach((failure) => failure.retry()) : undefined,
    /** A section joins once, when it is created, and reports through what it gets back. */
    join() {
      const id = Symbol();
      onCleanup(() => {
        setRemoving(toggle(id, false));
        setReading(toggle(id, false));
        setFailures((list) => list.filter((failure) => failure.id !== id));
      });
      return {
        setRemoving: (on: boolean) => setRemoving(toggle(id, on)),
        setReading: (on: boolean) => setReading(toggle(id, on)),
        setLoadFailure: (retry: (() => void) | undefined) =>
          setFailures((list) => [...list.filter((failure) => failure.id !== id), ...(retry ? [{ id, retry }] : [])]),
      };
    },
  };
}
export type PairingGroup = ReturnType<typeof createPairingGroup>;

/**
 * The list, remove and recovery rules that the pairing sections share. Each owner is one visit. A change of owner
 * drops the rows, the pending action and the lock of the old owner, and a late answer of an old owner changes
 * nothing, so the new owner can act at once. After an uncertain remote remove, no control works until a read of
 * the same gateway works. The section keeps its own availability rule, texts and row rendering. Inside a
 * `PairingGroup`, a removal anywhere in the group locks every control, and a failed list read goes to the group.
 */
export function createOwnerRows<Row>(options: {
  gateway: GatewayName;
  /** Names the list in the cache of last known answers. */
  name: string;
  ownerId: Accessor<string | undefined>;
  /** A remote gateway can commit a remove before its answer fails, so only then the outcome is uncertain. */
  uncertainRemove: boolean;
  list: () => Promise<Row[]>;
  remove: (row: Row) => Promise<void>;
  /** True when a failed list read says that the gateway cannot hold these rows at all. */
  isUnavailable: (cause: unknown) => boolean;
  onAvailable: (available: boolean) => void;
  /** The row count after each read, or `undefined` while the rows are unknown (loading, failed, no owner). */
  onRows?: (count: number | undefined) => void;
  loadFailure: string;
  removeFailure: string;
  group?: PairingGroup;
  /** Tell the group when the list cannot be read. A section that keeps quiet about failed reads sets this to false. */
  reportLoadFailure?: boolean;
}) {
  const [rows, setRows] = createSignal<Row[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string>();
  const [removeError, setRemoveError] = createSignal<string>();
  const [pending, setPending] = createSignal<string>();
  const [unavailable, setUnavailable] = createSignal(false);
  const [unknown, setUnknown] = createSignal(false);
  const report = options.group?.join();
  const locked = () => unknown() || pending() !== undefined || (options.group?.removing() ?? false);
  const setRemoval = (key?: string) => batch(() => {
    setPending(key);
    report?.setRemoving(key !== undefined);
  });
  let requestId = 0;
  // Whether the rows on screen are an answer, from this visit or from the last one of the same owner.
  let known = false;
  const cacheKey = (visit: Visit) => gatewayKey(options.gateway, options.name, visit.userId);
  // Each owner change starts a new visit object. An answer compares it by reference, so a held request of an
  // earlier visit changes nothing, also when the same owner comes back.
  type Visit = { userId: string };
  let activeVisit: Visit | undefined;
  let disposed = false;
  onCleanup(() => { disposed = true; activeVisit = undefined; requestId++; });
  const current = (visit: Visit) => !disposed && activeVisit === visit;

  const refresh = async (visit: Visit): Promise<boolean> => {
    const currentRequest = ++requestId;
    setLoading(true);
    setLoadError(undefined);
    if (!known) options.onRows?.(undefined);
    try {
      const next = await options.list();
      if (!current(visit) || currentRequest !== requestId) return false;
      known = true;
      putCached(cacheKey(visit), next);
      setRows((previous) => keepEqual(previous, next));
      options.onRows?.(next.length);
      setUnavailable(false);
      options.onAvailable(true);
      return true;
    } catch (cause) {
      if (current(visit) && currentRequest === requestId) {
        const unavailable = options.isUnavailable(cause) && !unknown();
        // A failed refresh keeps the last rows. After an uncertain remove they can be wrong.
        if (unavailable || unknown()) known = false;
        if (!known) {
          setRows([]);
          options.onRows?.(undefined);
        }
        // After a failed remote remove, an "unavailable" answer must not hide the error and Retry.
        if (unavailable) {
          setUnavailable(true);
          options.onAvailable(false);
        } else {
          setUnavailable(false);
          options.onAvailable(true);
          setLoadError(cause instanceof Error ? cause.message : options.loadFailure);
        }
      }
      return false;
    } finally {
      if (current(visit) && currentRequest === requestId) setLoading(false);
    }
  };

  createEffect(() => {
    const userId = options.ownerId();
    if (userId === activeVisit?.userId) return;
    const visit: Visit | undefined = userId ? { userId } : undefined;
    activeVisit = visit;
    const last = visit && peekCached<Row[]>(cacheKey(visit));
    known = last !== undefined;
    setRows(last ?? []);
    options.onRows?.(last?.length);
    setLoadError(undefined);
    setRemoveError(undefined);
    setRemoval();
    setUnknown(false);
    setUnavailable(false);
    if (visit) void refresh(visit);
    else {
      requestId++;
      setLoading(false);
    }
  });

  const retry = async () => {
    const visit = activeVisit;
    if (!visit) return;
    setRemoveError(undefined);
    const ok = await refresh(visit);
    if (current(visit) && ok) setUnknown(false);
  };

  /** `key` names the row in `pending`. */
  const remove = async (row: Row, key: string) => {
    const visit = activeVisit;
    if (!visit || locked()) return;
    setRemoval(key);
    setRemoveError(undefined);
    let failed = false;
    try {
      await options.remove(row);
      if (current(visit)) await refresh(visit);
    } catch (cause) {
      failed = true;
      if (current(visit)) {
        setRemoveError(cause instanceof Error ? cause.message : options.removeFailure);
        // Lock the controls before `pending` clears, so no click starts another write while the recovery read runs.
        if (options.uncertainRemove) setUnknown(true);
      }
    } finally {
      if (current(visit)) setRemoval();
    }
    if (failed && options.uncertainRemove && current(visit)) {
      const ok = await refresh(visit);
      // The lock stays until the same owner completes a successful read.
      if (current(visit) && ok) setUnknown(false);
    }
  };

  // After an uncertain remove the section says so itself, so the group hears only of a read that failed on its own.
  const loadFailed = () => loadError() !== undefined && !unknown();
  createEffect(() => report?.setReading(loading() && !known));
  createEffect(() => report?.setLoadFailure(options.reportLoadFailure !== false && loadFailed() ? () => void retry() : undefined));

  return { rows, loading, removeError, pending, locked, unavailable, unknown, retry, remove };
}
