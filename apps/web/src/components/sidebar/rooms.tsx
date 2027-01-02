/* The rooms as items of the sidebar. */
import { createResource, createSignal, lazy, Show, Suspense } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { archiveRoom, deleteRoom, renameRoom, roomHref } from "../../api/rooms";
import { knownAgents, loadAgents } from "../../lib/agent-list";
import { cacheRoomName, refreshRooms, removeSidebarRoom, roomListLoaded, roomListsRead, sidebarRooms, watchSidebarRooms, type SidebarRoom } from "../../lib/rooms";
import { roomPinKey } from "../../lib/sidebar-room-key";
import { putAtTopOfGroup } from "../../lib/sidebar-arrangement";
import { showToast } from "../../lib/toast";
import { threadsInSidebar } from "../../lib/thread-items";
import { roomLogUnread, roomUnread, type Screen } from "../../lib/unread";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import type { SidebarItem, SidebarSourceFactory } from "./items";
import { newThreadAction, useNewThread } from "./new-thread";
import { clickOwner } from "../chat/thread-actions";

const LazyNewRoomDialog = lazy(async () => ({ default: (await import("../NewRoomDialog")).NewRoomDialog }));

export function roomSource(props: {
  selectedPath: string;
  visible: boolean;
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  onSelect?: () => void;
  /** Act as with "Show threads as tabs" off. */
  tabsOff?: boolean;
}): SidebarSourceFactory {
  return (host) => {
    const navigate = useNavigate();
    const newThread = useNewThread(props.onSelect);
    watchSidebarRooms(() => props.visible);
    const rooms = () => new Map(sidebarRooms().map((room) => [roomPinKey(room), room]));
    /** The open New room dialog, and the group that the room goes to. */
    const [creating, setCreating] = createSignal<{ group?: string }>();
    const [deleting, setDeleting] = createSignal<SidebarRoom>();
    const [deleteError, setDeleteError] = createSignal("");
    const [agents] = createResource(() => !!creating(), () => loadAgents().catch(() => []), { initialValue: knownAgents() ?? [] });

    async function rename(target: SidebarRoom, name: string) {
      try {
        const saved = await renameRoom(target, name);
        cacheRoomName(target, saved.name);
        void refreshRooms();
      } catch (reason) {
        showToast((reason as Error).message, "error");
      }
    }
    async function archive(target: SidebarRoom) {
      try {
        await archiveRoom(target, true);
        removeSidebarRoom(target);
        void refreshRooms();
        showToast("Room archived", "success");
      } catch {
        showToast("Room could not be archived.", "error");
      }
    }
    async function confirmDeletion(target: SidebarRoom) {
      setDeleteError("");
      try {
        await deleteRoom(target);
      } catch (reason) {
        setDeleteError(reason instanceof Error ? reason.message : "Could not delete the room.");
        return;
      }
      setDeleting(undefined);
      removeSidebarRoom(target);
      if (props.selectedPath === roomHref(target)) navigate("/", { replace: true });
      void refreshRooms();
    }

    const items = new Map<string, SidebarItem>();
    function roomItem(key: string, first: SidebarRoom): SidebarItem {
      // A removed room keeps its last data until its row is gone.
      let last = first;
      const room = () => last = rooms().get(key) ?? last;
      // An unreadable gateway keeps its last list on screen, so its run flag is stale.
      const apart = () => threadsInSidebar(room().gateway, props.tabsOff);
      const working = () => (apart() ? room().roomWorking : room().working) === true && roomListLoaded(room().gateway);
      return {
        key,
        face: "hash",
        get name() { return room().name; },
        get href() { return roomHref(room()); },
        get gateway() { return room().gateway; },
        about: "Room",
        get palette() { return { at: room().lastMessageAt || undefined }; },
        get preview() {
          const last = room().lastMessage;
          // An older linked gateway leaves the field out, which is not the same as no message.
          if (last === undefined) return undefined;
          return last ? `${last.own ? "You" : last.author}: ${last.text}` : "No messages yet";
        },
        get unread() { return (apart() ? roomLogUnread : roomUnread)(room(), props.screen); },
        get working() { return working(); },
        get time() {
          const at = room().lastMessageAt;
          return at ? { at, label: props.relativeTime(at, props.now) } : undefined;
        },
        get status() { return working() ? ", an agent is working" : undefined; },
        get selected() { return props.selectedPath === roomHref(room()) && !(apart() && props.screen.thread); },
        get rename() { return room().role === "owner" ? (name: string) => void rename(room(), name) : undefined; },
        get first() {
          return apart() ? newThreadAction(() => newThread({ roomId: room().id, gateway: room().gateway })) : undefined;
        },
        get actions() {
          if (room().role !== "owner") return undefined;
          return [
            { label: "Archive", icon: "archive" as const, run: () => { host.dismissMenu(); void archive(room()); } },
            { label: "Delete room…", icon: "trash" as const, danger: true, run: () => {
              setDeleteError("");
              setDeleting(room());
              host.dismissMenu();
            } },
          ];
        },
        onClick: (event) => {
          if (apart()) clickOwner(event, roomHref(room()));
          props.onSelect?.();
        },
      };
    }

    return {
      keys: () => sidebarRooms().map(roomPinKey),
      item: (key) => {
        const known = items.get(key);
        if (known) return known;
        const room = rooms().get(key);
        if (!room) return;
        const item = roomItem(key, room);
        items.set(key, item);
        return item;
      },
      loaded: roomListsRead,
      entries: (group) => [{ label: "New room", icon: "hash", order: 2, run: () => { host.dismissMenu(); setCreating({ group }); } }],
      overlay: () => (<>
        <Show when={deleting()}>{(target) =>
          <ConfirmDialog title="Delete room?" description="This permanently deletes the room and all its history."
            confirmLabel="Delete room" danger error={deleteError()}
            onCancel={() => setDeleting(undefined)} onConfirm={() => confirmDeletion(target())} />
        }</Show>
        <Show when={creating()}>
          <Suspense>
            <LazyNewRoomDialog agents={agents.latest} onClose={() => setCreating(undefined)} onCreate={(room) => {
              const group = creating()?.group;
              setCreating(undefined);
              if (group) void putAtTopOfGroup(roomPinKey(room), group, "the new room");
              void refreshRooms();
              navigate(roomHref(room));
              props.onSelect?.();
            }} />
          </Suspense>
        </Show>
      </>),
    };
  };
}
