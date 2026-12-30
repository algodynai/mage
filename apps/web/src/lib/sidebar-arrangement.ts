/*
 * The one store of the sidebar arrangement for each account. The sidebar list and the room panel share it,
 * so both show the same pins, and a save goes on after the phone sidebar closes.
 */
import { API_BASE, apiFetch } from "../api/core";
import type { RoomRef } from "../api/rooms";
import { emptyArrangement, keepLeftOut, pin, removeKey, toTopOfGroup, unpin, type Arrangement } from "./arrangement";
import { capabilities } from "./capabilities";
import { roomPinKey } from "./sidebar-room-key";
import { showToast } from "./toast";

const url = API_BASE + "/me/sidebar-arrangement";

export type ArrangementSave = { message: string; error: string; movedId?: string };
export type ArrangementState = {
  /** What the screen shows: the saved state and the changes that wait for their save. */
  arrangement: Arrangement;
  pending: number;
  /** The announcement of the last change. Empty after a failed save. */
  message: string;
  failed?: ArrangementSave;
};
type Listener = (state: ArrangementState, cause: "read" | "change") => void;
type Write = ArrangementSave & { arrangement: Arrangement };

async function request(body?: Arrangement): Promise<Arrangement> {
  const response = await apiFetch(url, {
    signal: AbortSignal.timeout(15_000),
    ...(body && { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error("Unable to save or load the sidebar");
  const result = await response.json() as Partial<Arrangement> | null;
  const keys = (value: unknown): value is string[] => Array.isArray(value) && value.every((key) => typeof key === "string");
  const { items, pinned, groups } = result ?? {};
  if (!keys(items) || !keys(pinned) || !Array.isArray(groups) ||
    !groups.every((group) => group && typeof group.id === "string" && typeof group.name === "string" && keys(group.items))) {
    throw new Error("Invalid sidebar arrangement");
  }
  return { items, pinned, groups };
}

const viewer = () => capabilities.multiUser ? capabilities.user?.id : "local";

function createStore(owner: string | undefined) {
  let state: ArrangementState = { arrangement: emptyArrangement, pending: 0, message: "" };
  let confirmed: Arrangement | undefined;
  let queued: Write | undefined;
  let draining: Promise<boolean>;
  /** Keys removed while a save runs. Its answer must not bring them back. */
  let removed: string[] = [];
  /** A read that is older than the newest revision is thrown away. */
  let revision = 0;
  let newest: { started: number; run: Promise<void> } | undefined;
  const listeners = new Set<Listener>();
  const publish = (next: ArrangementState, cause: "read" | "change" = "change") => {
    state = next;
    listeners.forEach((listener) => listener(next, cause));
  };
  async function drain(write: Write | undefined) {
    while (write) {
      try {
        if (viewer() !== owner) throw new Error("Sidebar account changed");
        removed = [];
        const answer = await request(write.arrangement);
        confirmed = removed.reduce(removeKey, keepLeftOut(answer, write.arrangement));
      } catch {
        queued = undefined;
        publish({ arrangement: confirmed ?? emptyArrangement, pending: 0, message: "", failed: write });
        return false;
      }
      write = queued;
      queued = undefined;
      publish(write
        ? { arrangement: write.arrangement, pending: 1, message: write.message }
        : { arrangement: confirmed, pending: 0, message: state.message });
    }
    return true;
  }
  return {
    current: () => state,
    /** True after the first answer of the gateway. */
    answered: () => confirmed !== undefined,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /**
     * Throws when the newest read fails, also for a reader that a newer read overtook: each view must
     * learn of the failure. Does nothing while a save runs.
     */
    read(): Promise<void> {
      if (state.pending) return Promise.resolve();
      const started = ++revision;
      /** The read that overtook this one. None after a change or a drag, which also outdate the answer. */
      const overtaking = () => newest && newest.started > started ? newest.run : undefined;
      const run = (async (): Promise<void> => {
        try {
          const answer = await request();
          if (started !== revision) return overtaking();
          confirmed = keepLeftOut(answer, confirmed ?? emptyArrangement);
          publish({ ...state, arrangement: confirmed }, "read");
        } catch (error) {
          if (started === revision) throw error;
          return overtaking();
        }
      })();
      newest = { started, run };
      return run;
    },
    /**
     * Waits for the first answer of the gateway. Unlike `read`, it keeps its answer when a newer read starts:
     * a change before the first answer would save no groups, and the gateway would delete them all.
     */
    async answer() {
      if (confirmed) return;
      const answer = await request();
      if (confirmed) return;
      confirmed = answer;
      publish({ ...state, arrangement: confirmed }, "read");
    },
    /** Drops the answer of each read that runs now, for example when a drag starts. */
    hold() { revision++; },
    /** Shows the change at once and saves it. False when the save, or one before it, fails. */
    change(change: (arrangement: Arrangement) => Arrangement, save: ArrangementSave) {
      revision++;
      const write = { ...save, arrangement: change(state.arrangement) };
      const busy = state.pending > 0;
      if (busy) queued = write;
      publish({ ...state, arrangement: write.arrangement, message: save.message, pending: busy ? 2 : 1 });
      if (!busy) draining = drain(write);
      return draining;
    },
    /** For an item that is gone for good. It saves nothing. */
    remove(key: string) {
      revision++;
      removed.push(key);
      if (confirmed) confirmed = removeKey(confirmed, key);
      if (queued) queued = { ...queued, arrangement: removeKey(queued.arrangement, key) };
      publish({ ...state, arrangement: removeKey(state.arrangement, key) });
    },
  };
}

const stores = new Map<string, ReturnType<typeof createStore>>();

export function sidebarArrangement() {
  const owner = viewer();
  if (!owner) return createStore(owner);
  let store = stores.get(owner);
  if (!store) stores.set(owner, store = createStore(owner));
  return store;
}

/** A test file is one page: without this, a later test sees the keys that an earlier one left. */
export const resetSidebarArrangementForTests = () => stores.clear();

/** Pins or unpins a room. Rejects when the save fails. */
export async function setRoomPinned(room: RoomRef & { name: string }, pinned: boolean) {
  const key = roomPinKey(room);
  const saved = await sidebarArrangement().change((current) => pinned ? pin(current, key) : unpin(current, key), {
    message: room.name + (pinned ? " pinned to the top." : " unpinned."),
    error: "Couldn't save the room’s position.",
  });
  if (!saved) throw new Error("Room pin was not saved");
}

/** Puts a new or moved item first in a group. A group that is gone leaves it where the gateway puts it. */
export async function putAtTopOfGroup(key: string, groupId: string, name: string) {
  const store = sidebarArrangement();
  const error = `Couldn't put ${name} in the group.`;
  try {
    await store.answer();
  } catch {
    return showToast(error, "error");
  }
  const group = store.current().arrangement.groups.find((other) => other.id === groupId);
  if (!group) return;
  const saved = await store.change((current) => toTopOfGroup(current, key, groupId),
    { message: `Moved ${name} to ${group.name}.`, error, movedId: key });
  if (!saved) showToast(error, "error");
}
