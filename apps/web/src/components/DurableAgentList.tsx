import { Icon, type IconName } from "./ui/Icon";
import { Button, ButtonLink } from "./ui/Button";
import { A, useBeforeLeave, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createResource, createSignal, createUniqueId, For, lazy, on, onCleanup, onMount, Show, Suspense, untrack, type JSX } from "solid-js";
import { fetchAgentFocus, knownAgentFocus } from "../api/agent-focus";
import { deleteAgent } from "../api/agents";
import { fetchMainAgentPreference } from "../api/main-agent";
import { useGatewayModes } from "../lib/account-teams";
import { agentActivity, agentExitPhase, finishedAgentTurns } from "../lib/agent-activity";
import { agentUnread, roomUnread, type Screen } from "../lib/unread";
import { agentsChanged, knownAgents, loadAgents, setKnownAgents } from "../lib/agent-list";
import { prefetchChat } from "../lib/chat-prefetch";
import { registerNova } from "../lib/nova";
import { gatewayInitials } from "../lib/gateway-initials";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { peekCached, putCached } from "../api/cache";
import { archiveRoom, deleteRoom, renameRoom, roomHref } from "../api/rooms";
import { cacheRoomName, refreshRooms, removeSidebarRoom, roomsExpectedEmpty, roomsLoaded, sidebarRooms, watchSidebarRooms, roomListLoaded, type SidebarRoom } from "../lib/rooms";
import { completePins, readOrder, saverForViewer, setSidebarRoomPin, type SidebarGroup, type SidebarLayout } from "../lib/sidebar-order";
import { roomPinKey, roomPinPrefix } from "../lib/sidebar-room-key";
import { showToast } from "../lib/toast";
import { createCanCreateAgent } from "../lib/can-create-agent";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import "./DurableAgentList.css";
import "./RemoteAgentMark.css";

const LazyNewRoomDialog = lazy(async () => ({ default: (await import("./NewRoomDialog")).NewRoomDialog }));

const scrollKey = "agents-scroll";
const orderLoadError = "Agent order could not be loaded.";

function SidebarEmptyRow(props: { icon?: IconName; role?: "alert"; text: string; children?: JSX.Element }) {
  return (
    <div class="sidebar-empty" role={props.role}>
      <p>
        <Show when={props.icon}>{(name) => <Icon name={name()} aria-hidden="true" />}</Show>
        {props.text}
      </p>
      {props.children}
    </div>
  );
}

export type SidebarMenuProps = {
  label: string;
  children: JSX.Element;
  trigger?: JSX.Element;
  anchor?: () => HTMLElement;
  openWith?: (open: () => void) => void;
};

type AgentDeletion = { id: string; phase: "confirm" | "deleting" | "leaving" | "failed"; message?: string };
const collapsedGroupsKey = "mage:collapsed-agent-groups";
const roomsCollapsedKey = "mage:collapsed-rooms";
const agentsCollapsedKey = "mage:collapsed-agents";

function readCollapsedGroups(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(collapsedGroupsKey) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

type RelativeAgent = { id: string; after: boolean };

function insertAgent(ids: string[], id: string, relative?: RelativeAgent) {
  const index = relative ? ids.indexOf(relative.id) : -1;
  const at = index < 0 ? ids.length : index + Number(relative?.after);
  return [...ids.slice(0, at), id, ...ids.slice(at)];
}

function changeGroup(groups: SidebarGroup[], id: string, destination?: string, relative?: RelativeAgent): SidebarGroup[] {
  return groups.map((group) => {
    const members = group.agentIds.filter((member) => member !== id);
    return { ...group, agentIds: group.id === destination ? insertAgent(members, id, relative) : members };
  });
}

type Press = {
  id: string;
  row: HTMLDivElement;
  pointerId: number;
  x: number;
  y: number;
  pointerX: number;
  pointerY: number;
};

type Drag = {
  card: HTMLElement;
  cover: HTMLElement;
  origin: DOMRect;
  left: number;
  top: number;
  frame: number;
};

type DropTarget =
  | { kind: "pin" }
  | { kind: "group"; groupId: string }
  | { kind: "row"; relative: RelativeAgent; line: { x: number; y: number; width: number; height: number } };

export function DurableAgentList(props: {
  selectedId?: string;
  selectedPath: string;
  visible: boolean;
  /** The conversation on the screen. */
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  Menu: (props: SidebarMenuProps) => JSX.Element;
  dismissMenu: () => void;
  onSelect?: () => void;
  announceFinish: (text: string) => void;
}) {
  const navigate = useNavigate();
  const { anyMultiUser } = useGatewayModes();
  const canCreateAgent = createCanCreateAgent();
  const [creatingRoom, setCreatingRoom] = createSignal(false);
  const [deletingRoom, setDeletingRoom] = createSignal<SidebarRoom>();
  const [deleteRoomError, setDeleteRoomError] = createSignal("");
  const [agentsCollapsed, setAgentsCollapsed] = createSignal(localStorage.getItem(agentsCollapsedKey) === "1");
  function setAgentsFolded(collapsed: boolean) {
    setAgentsCollapsed(collapsed);
    localStorage.setItem(agentsCollapsedKey, collapsed ? "1" : "0");
  }
  const [roomsCollapsed, setRoomsCollapsed] = createSignal(localStorage.getItem(roomsCollapsedKey) === "1");
  const toggleRooms = () => {
    const next = !roomsCollapsed();
    setRoomsCollapsed(next);
    localStorage.setItem(roomsCollapsedKey, next ? "1" : "0");
  };
  watchSidebarRooms(() => props.visible);
  const rooms = createMemo(() => new Map(sidebarRooms().map((room) => [roomHref(room), room])));
  const showEmptyRooms = () => (roomsLoaded() || roomsExpectedEmpty()) && rooms().size === 0;
  const unpinnedRoomPaths = () => [...rooms()].filter(([path, room]) => !room.pinned && (!roomsCollapsed() || path === props.selectedPath)).map(([path]) => path);
  const roomPins = createMemo(() => new Map(sidebarRooms().filter((room) => room.pinned).map((room) => [roomPinKey(room), room])));

  function renderRoom(id: string, tile = false) {
    const lookup = () => (tile ? roomPins() : rooms()).get(id);
    const room = createMemo((previous: SidebarRoom) => lookup() ?? previous, lookup()!);
    const href = roomHref(room());
    // An unreadable gateway keeps its last list on screen, so its run flag is stale.
    const working = () => room().working && roomListLoaded(room().gateway);
    if (tile) onCleanup(() => { if (press?.id === id) clearDrag(); });

    // The name that the field started with. Undefined while the row shows its link.
    const [renaming, setRenaming] = createSignal<string>();
    let link!: HTMLAnchorElement;
    async function finishRename(input: HTMLInputElement, keep: boolean, refocus: boolean) {
      const original = renaming();
      if (original === undefined) return;
      const name = input.value.trim();
      setRenaming(undefined);
      if (refocus) queueMicrotask(() => link.focus());
      if (!keep || !name || name === original) return;
      const target = room();
      try {
        const saved = await renameRoom(target, name);
        cacheRoomName(target, saved.name);
        void refreshRooms();
      } catch (reason) {
        showToast((reason as Error).message, "error");
      }
    }

    return (
      <div class="session-row-wrap durable-room-row" classList={{ "durable-pinned-tile": tile }}
        role={tile ? "listitem" : undefined} data-agent-id={tile ? id : undefined}
        onPointerDown={(event) => {
          if (tile && renaming() === undefined && !deletionBusy() && !(event.target as Element).closest(".session-actions")) {
            pointerDown(event, id, event.currentTarget);
          }
        }}>
        <Show when={renaming() === undefined} fallback={
          <div class="session-row durable-room-link" classList={{ active: props.selectedPath === href }}>
            <span class="durable-room-hash">#</span>
            <span class="durable-room-line">
              <input class="durable-group-rename" type="text" aria-label="Room name" maxLength={200}
                autocomplete="off" spellcheck={false} value={untrack(renaming)}
                ref={(input) => queueMicrotask(() => { input.focus(); input.select(); })}
                onKeyDown={(event) => {
                  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                  event.preventDefault();
                  event.stopPropagation();
                  void finishRename(event.currentTarget, event.key === "Enter", true);
                }}
                onBlur={(event) => void finishRename(event.currentTarget, true, false)} />
            </span>
          </div>
        }>
        <A ref={link} href={href} class="session-row durable-room-link" draggable={false}
          classList={{ active: props.selectedPath === href }} onClick={() => props.onSelect?.()}
          aria-current={props.selectedPath === href ? "page" : undefined}
          aria-keyshortcuts={tile ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
          onKeyDown={(event) => { if (tile) reorderWithKeyboard(event, id); }}>
          <span class="durable-room-hash">
            #
            <Show when={working()}>
              <span class="durable-agent-energy" aria-hidden="true">
                <canvas ref={(canvas) => onCleanup(registerNova(canvas, list))} />
              </span>
            </Show>
          </span>
          <span class="durable-room-line">
            <span class="durable-agent-name">{room().name}</span>
            <Show when={room().gateway}>{(gateway) =>
              <span class="remote-agent-mark" title={`Runs on ${gateway()} (linked gateway)`}>@{gatewayInitials(gateway())}</span>
            }</Show>
          </span>
          <Show when={working()}>
            <span class="durable-agent-sr-only">, an agent is working</span>
          </Show>
          <Show when={roomUnread(room(), props.screen)}>
            <span class="durable-room-unread" role="img" aria-label="Unread" />
          </Show>
        </A>
        </Show>
        <props.Menu label={room().name + " menu"}>
          <button type="button" class="session-action" onClick={async () => {
            const target = room();
            props.dismissMenu();
            try {
              await setSidebarRoomPin(target, !target.pinned);
            } catch {
              showToast("Room pin could not be updated.", "error");
            }
          }}>
            <Icon name={room().pinned ? "pin-off" : "pin"} aria-hidden="true" />
            {room().pinned ? "Unpin" : "Pin to top"}
          </button>
          <Show when={room().role === "owner"}>
            <button type="button" class="session-action" onClick={() => {
              props.dismissMenu();
              setRenaming(room().name);
            }}>
              <Icon name="pen" aria-hidden="true" />Rename
            </button>
            <hr class="session-menu-separator" />
            <button type="button" class="session-action" onClick={async () => {
              const target = room();
              props.dismissMenu();
              try {
                await archiveRoom(target, true);
                removeSidebarRoom(target);
                void refreshRooms();
                showToast("Room archived", "success");
              } catch {
                showToast("Room could not be archived.", "error");
              }
            }}>
              <Icon name="archive" aria-hidden="true" />Archive
            </button>
            <button type="button" class="session-action durable-agent-delete-action" onClick={() => {
              setDeleteRoomError("");
              setDeletingRoom(room());
              props.dismissMenu();
            }}>
              <Icon name="trash" aria-hidden="true" />Delete room…
            </button>
          </Show>
        </props.Menu>
      </div>
    );
  }
  async function confirmRoomDeletion(target: SidebarRoom) {
    setDeleteRoomError("");
    try {
      await deleteRoom(target);
    } catch (reason) {
      setDeleteRoomError(reason instanceof Error ? reason.message : "Could not delete the room.");
      return;
    }
    setDeletingRoom(undefined);
    removeSidebarRoom(target);
    if (props.selectedPath === roomHref(target)) navigate("/", { replace: true });
    void refreshRooms();
  }
  // The row shows as selected from the click on, before the page is ready to change.
  const [opening, setOpening] = createSignal<string>();
  let focusLookup: symbol | undefined;
  const cancelOpening = () => {
    focusLookup = undefined;
    setOpening(undefined);
  };
  useBeforeLeave(cancelOpening);
  onCleanup(cancelOpening);

  let dwell: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(dwell));
  /** The pointer or the focus is on a row: read what a click on it needs. */
  function prefetchAgent(id: string) {
    clearTimeout(dwell);
    if (id === props.selectedId) return;
    const linked = agentList().some((agent) => agent.id === id && agent.gateway);
    const thread = linked ? undefined : knownAgentFocus(id);
    if (thread !== undefined) prefetchChat(id, thread ?? undefined);
    else void fetchAgentFocus(id).then((found) => prefetchChat(id, found ?? undefined), () => undefined);
  }

  function openAgent(event: MouseEvent, id: string, linked?: { name: string; gateway?: string }) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    cancelOpening();
    if (id === props.selectedId) {
      props.onSelect?.();
      return;
    }

    event.preventDefault();
    const deadline = Date.now() + 2_000;
    const go = (thread: string | null) => {
      const query = thread ? "?" + new URLSearchParams({ thread }) : "";
      // Give Main a brief detail attempt even if focus used the whole deadline.
      const state = !thread && linked
        ? { linkedMain: { id, name: linked.name, deadline: Math.max(deadline, Date.now() + 100), gateway: linked.gateway } }
        : undefined;
      navigate(`/chat/${encodeURIComponent(id)}${query}`, { state });
      props.onSelect?.();
    };
    // The activity of a linked agent can be a minute old, so its gateway must answer. The pointer already asked it.
    const known = linked ? undefined : knownAgentFocus(id);
    if (known !== undefined) {
      go(known);
      return;
    }
    const lookup = focusLookup = Symbol();
    setOpening(id);
    void fetchAgentFocus(id).catch(() => null).then((thread) => {
      if (focusLookup !== lookup) return;
      go(thread);
      cancelOpening();
    });
  }

  const saves = saverForViewer();
  const initialSave = saves.current();
  const [error, setError] = createSignal("");
  const [saveError, setSaveError] = createSignal(initialSave.failed?.error ?? "");
  const [announcement, setAnnouncement] = createSignal(initialSave.message);
  const [agentsLoaded, setAgentsLoaded] = createSignal(knownAgents() !== undefined);
  const [agentsLoadFailed, setAgentsLoadFailed] = createSignal(false);
  const hintId = createUniqueId();
  const [agents, { refetch, mutate }] = createResource(async () => {
    try {
      const items = await loadAgents();
      setAgentsLoaded(true);
      setAgentsLoadFailed(false);
      return items;
    } catch { /* Show the read failure and retry on focus. */ }
    setAgentsLoadFailed(true);
    return [];
  }, { initialValue: knownAgents() ?? [] });
  // `latest`: a read of the pending resource would replace the whole app with its loading fallback.
  const agentList = () => agents.latest;
  createEffect(on(finishedAgentTurns, (finished) => {
    if (!finished.length) return;
    const names = new Map(agentList().map(({ id, name }) => [id, name]));
    props.announceFinish(finished.map((id) =>
      (names.get(id) ?? id) + " finished." + (agentUnread(id, props.screen) ? " New message." : "")
    ).join(" "));
  }, { defer: true }));
  const [layout, setLayout] = createSignal(initialSave.layout);
  const [mainAgent, { refetch: refreshMainAgent }] = createResource(
    () => agentList().some((agent) => agent.canDelete && !agent.gateway),
    () => fetchMainAgentPreference().catch(() => null),
    { initialValue: null },
  );
  const [deletion, setDeletion] = createSignal<AgentDeletion>();
  const deletionBusy = () => deletion()?.phase === "deleting" || deletion()?.phase === "leaving";
  const confirming = (id: string) => deletion()?.id === id && deletion()?.phase !== "failed";
  const [collapsedGroups, setCollapsedGroups] = createSignal(readCollapsedGroups());
  const [editing, setEditing] = createSignal<{ id: string; fresh?: SidebarGroup }>();
  const [ready, setReady] = createSignal(initialSave.pending > 0);
  const [dragging, setDragging] = createSignal(false);
  const [drop, setDrop] = createSignal<DropTarget>();
  let list!: HTMLDivElement;
  let pinZone: HTMLDivElement | undefined;
  let pinShelf: HTMLElement | undefined;
  let press: Press | undefined;
  let drag: Drag | undefined;
  let spring: ReturnType<typeof setTimeout> | undefined;
  let suppressClick = false;
  const animations = new WeakMap<HTMLElement, Animation[]>();
  const [pendingSaves, setPendingSaves] = createSignal(initialSave.pending);
  let orderRead = 0;
  async function refreshOrder() {
    if (pendingSaves() || drag || deletionBusy()) return;
    const request = ++orderRead;
    try {
      const next = await readOrder();
      if (request !== orderRead) return;
      saves.acceptRead(next);
      setLayout(next);
      setReady(true);
      setError((previous) => previous === orderLoadError ? "" : previous);
    } catch {
      if (request === orderRead) setError(orderLoadError);
    }
  }
  void refreshOrder();

  const displayed = createMemo(() => {
    const remaining = new Map(agentList().map((agent) => [agent.id, agent]));
    const ordered = [];
    for (const id of layout().agentIds) {
      const agent = remaining.get(id);
      if (!agent) continue;
      ordered.push(agent);
      remaining.delete(id);
    }
    return [...ordered, ...remaining.values()];
  }, [], {
    equals: (before, after) => before.length === after.length && before.every((agent, index) => agent === after[index]),
  });
  const displayedIds = createMemo(() => displayed().map(({ id }) => id));
  const agentsById = createMemo(() => new Map(agentList().map((agent) => [agent.id, agent])));
  const orderedPins = createMemo(() => completePins(layout().pinned));
  const pinned = createMemo(() => new Set(orderedPins()));

  const groups = createMemo(() => {
    const fresh = editing()?.fresh;
    if (!fresh) return layout().groups;
    const member = fresh.agentIds[0];
    return [...(member ? changeGroup(layout().groups, member) : layout().groups), fresh];
  });
  const groupFor = createMemo(() => new Map(groups().flatMap((group) => group.agentIds.map((id) => [id, group] as const))));
  const shownPins = createMemo(() => orderedPins().filter((id) => agentsById().has(id) || roomPins().has(id)));
  function syncShelfInset() {
    const shelf = pinShelf;
    if (!shelf?.isConnected) {
      list.style.removeProperty("scroll-padding-top");
      return 0;
    }
    const height = shelf.offsetHeight;
    const tooTall = height > list.clientHeight / 2;
    shelf.classList.toggle("durable-pinned-shelf-scrolls", tooTall);
    const inset = tooTall ? 0 : height;
    list.style.scrollPaddingTop = `${inset}px`;
    return inset;
  }

  createEffect(on(() => shownPins().length > 0, () => {
    syncShelfInset();
    if (!pinShelf?.isConnected || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(syncShelfInset);
    resize.observe(pinShelf, { box: "border-box" });
    resize.observe(list);
    onCleanup(() => resize.disconnect());
  }));
  const ungrouped = () => displayedIds().filter((id) => !pinned().has(id) && !groupFor().has(id));
  const visibleMembers = (group: SidebarGroup) => group.agentIds.filter((id) => agentsById().has(id));
  const shownMembers = (group: SidebarGroup) => visibleMembers(group).filter((id) => !pinned().has(id));
  const section = (id: string) => {
    if (pinned().has(id)) return shownPins();
    const group = groupFor().get(id);
    return group ? shownMembers(group) : ungrouped();
  };

  const refreshAgents = () => { if (!deletionBusy()) void refetch(); };
  const onAgentsChanged = () => {
    agentsChanged();
    refreshAgents();
  };
  const onMainAgentChanged = () => { void refreshMainAgent(); };
  const onFocus = () => { refreshAgents(); void refreshOrder(); onMainAgentChanged(); };
  window.addEventListener("focus", onFocus);
  window.addEventListener("chat-projects-changed", onAgentsChanged);
  window.addEventListener("main-agent-changed", onMainAgentChanged);
  onCleanup(() => {
    orderRead++;
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("chat-projects-changed", onAgentsChanged);
    window.removeEventListener("main-agent-changed", onMainAgentChanged);
  });

  onMount(() => { list.scrollTop = peekCached<number>(scrollKey) ?? 0; });

  const rows = () => Array.from(list.querySelectorAll<HTMLElement>("[data-agent-id]"));
  const snapshot = () => {
    const positions = new Map<string, { top: number; left: number }>(
      rows().map((row) => [row.dataset.agentId!, row.getBoundingClientRect()]),
    );
    if (press && drag) positions.set(press.id, { top: drag.top, left: drag.left });
    return positions;
  };
  const rowFor = (id: string) => rows().find((row) => row.dataset.agentId === id);

  function cancelDelete(id: string) {
    if (deletionBusy()) return;
    setDeletion(undefined);
    queueMicrotask(() => rowFor(id)?.querySelector("a")?.focus());
  }

  function startDelete(id: string) {
    if (deletionBusy()) return;
    props.dismissMenu();
    setDeletion({ id, phase: "confirm" });
  }

  async function confirmDelete(id: string) {
    if (!confirming(id) || deletionBusy() || pendingSaves()) return;
    const name = agentsById().get(id)?.name ?? id;
    setDeletion({ id, phase: "deleting" });
    try {
      await deleteAgent(id);
    } catch (error) {
      setDeletion({ id, phase: "failed", message: error instanceof Error && error.name !== "TimeoutError" ? error.message : undefined });
      return;
    }
    setDeletion({ id, phase: "leaving" });
    const row = rowFor(id);
    const order = rows().filter((item) => agentsById().has(item.dataset.agentId!));
    const index = row ? order.indexOf(row) : -1;
    const neighbour = index >= 0 ? (order[index + 1] ?? order[index - 1])?.dataset.agentId : undefined;
    if (row?.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const feedback = list.querySelector<HTMLElement>(".durable-pinned-shelf > .durable-agent-confirm");
      const animations = (feedback ? [row, feedback] : [row]).map((element) => {
        element.classList.add("durable-agent-leaving");
        return element.animate(
          [{ height: element.getBoundingClientRect().height + "px", opacity: 1 }, { height: "0px", opacity: 0 }],
          { duration: 200, easing: "ease-out", fill: "forwards" },
        ).finished;
      });
      await Promise.allSettled(animations);
    }
    ++orderRead;
    const remaining = (ids: string[]) => ids.filter((item) => item !== id);
    const current = layout();
    const afterDelete = {
      agentIds: remaining(current.agentIds),
      pinned: remaining(current.pinned),
      groups: current.groups.map((group) => ({ ...group, agentIds: remaining(group.agentIds) })),
    };
    mutate((items) => items.filter((agent) => agent.id !== id));
    setKnownAgents(agentList());
    saves.acceptRead(afterDelete);
    setLayout(afterDelete);
    setDeletion(undefined);
    setAnnouncement(`${name} deleted.`);
    if (props.selectedId === id) navigate(neighbour ? `/chat/${encodeURIComponent(neighbour)}` : "/agents");
    if (neighbour) queueMicrotask(() => rowFor(neighbour)?.querySelector("a")?.focus());
    void refreshOrder();
  }

  function renderConfirmation(id: string) {
    const agent = () => agentsById().get(id);
    const question = () => `Delete ${agent()?.name ?? id}?`;
    return (
      <div class="durable-agent-confirm" role="group" aria-label={question()} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          cancelDelete(id);
        }
      }}>
        <div class="durable-agent-confirm-copy">
          <span class="session-avatar"><AgentAvatarFill avatar={agent()?.avatar} agentId={id} draggable={false} /></span>
          <div>
            <strong>{question()}</strong>
            <p><Show when={agent()?.gateway} fallback={agentActivity(id)?.running
              ? "It stops working, then moves to the agent trash with its chats and memory."
              : "It moves to the agent trash, with its chats, threads and memory."}>
              {(host) => <>It moves to <span>{host()}'s</span> agent trash, with its chats and memory.</>}
            </Show></p>
          </div>
        </div>
        <div class="durable-agent-confirm-actions">
          <button type="button" disabled={deletionBusy()} onClick={() => cancelDelete(id)}>Cancel</button>
          <button type="button" class="durable-agent-confirm-delete" aria-label="Delete"
            aria-busy={deletionBusy()} disabled={deletionBusy() || pendingSaves() > 0}
            onClick={() => void confirmDelete(id)}
            ref={(button) => queueMicrotask(() => { if (button.isConnected) button.focus(); })}>
            <Show when={deletionBusy()} fallback="Delete">
              <span class="durable-agent-delete-spinner" role="img" aria-label="Deleting" />
            </Show>
          </button>
        </div>
      </div>
    );
  }

  function renderDeleteError(id: string) {
    return (
      <div class="durable-agent-delete-error" role="alert">
        <Icon name="circle-exclamation-point" aria-hidden="true" />
        <span>Couldn't delete.{deletion()?.message ? ` ${deletion()?.message}` : ""}</span>
        <button type="button" onClick={() => startDelete(id)}
          ref={(button) => queueMicrotask(() => { if (button.isConnected) button.focus(); })}>Try again</button>
      </div>
    );
  }

  function reveal(row: HTMLElement) {
    const shelfInset = syncShelfInset();
    if (shelfInset && pinShelf?.contains(row)) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop + shelfInset) list.scrollTop = Math.max(0, top - shelfInset);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  function flip(first: ReturnType<typeof snapshot>, id: string, landed = false) {
    const elements = rows();
    const styles = getComputedStyle(list);
    const motion = (name: "shift" | "land") => ({
      duration: parseFloat(styles.getPropertyValue(`--t-${name}`)) || 0,
      easing: styles.getPropertyValue(`--ease-${name}`) || "ease",
    });
    const shift = motion("shift");
    const land = motion("land");
    for (const row of elements) animations.get(row)?.forEach((animation) => animation.cancel());
    const lead = rowFor(id);
    if (landed) lead?.classList.remove("landed");
    const distances = elements.map((row) => {
      const now = row.getBoundingClientRect();
      const before = first.get(row.dataset.agentId!) ?? now;
      return { x: before.left - now.left, y: before.top - now.top };
    });
    elements.forEach((row, index) => {
      const delta = distances[index];
      const moving = row === lead ? land : shift;
      if (!moving.duration) return;
      const running: Animation[] = [];
      if (delta.x || delta.y || row === lead) {
        const zIndex = row === lead ? "2" : "auto";
        running.push(row.animate([
          { transform: `translate(${delta.x}px, ${delta.y}px)`, zIndex },
          { transform: "none", zIndex },
        ], moving));
      }
      const link = row === lead && row.querySelector("a");
      if (link) {
        running.push(link.animate([
          { transform: "scale(var(--lift-scale))", backgroundColor: "var(--dnd-lift-bg)", boxShadow: "var(--dnd-lift-shadow)" },
          { transform: "scale(1)", backgroundColor: getComputedStyle(link).backgroundColor, boxShadow: "none" },
        ], land));
      }
      if (running.length) animations.set(row, running);
    });
    if (landed && lead) lead.classList.add("landed");
  }

  function move(id: string, index: number, first = snapshot()) {
    const ids = section(id);
    const from = ids.indexOf(id);
    if (!ready() || drag || from === index || from < 0 || index < 0 || index >= ids.length) return false;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(index, 0, id);
    const name = (agentsById().get(id) ?? roomPins().get(id))?.name ?? id;
    const sectionIds = new Set(ids);
    const replace = (stored: string[], replacement = next) => {
      let index = 0;
      return stored.map((item) => sectionIds.has(item) ? replacement[index++] : item);
    };
    const group = groupFor().get(id);
    const oldAgents = ids.filter((item) => agentsById().has(item));
    const newAgents = next.filter((item) => agentsById().has(item));
    const agentsMoved = newAgents.some((item, index) => item !== oldAgents[index]);
    const nextLayout = {
      agentIds: agentsMoved ? replace(displayedIds(), newAgents) : displayedIds(),
      pinned: pinned().has(id) ? replace(orderedPins()) : layout().pinned,
      groups: !pinned().has(id) && group
        ? layout().groups.map((item) => item.id === group.id ? { ...item, agentIds: replace(item.agentIds) } : item)
        : layout().groups,
    };
    save(nextLayout, `${name} moved to position ${index + 1} of ${ids.length}.`, id, first,
      `Couldn't save the new order. ${name} went back to its place.`);
    return true;
  }

  function reorderWithKeyboard(event: KeyboardEvent, id: string) {
    if (!ready() || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    move(id, section(id).indexOf(id) + (event.key === "ArrowUp" ? -1 : 1));
  }

  function save(next: SidebarLayout, message: string, id?: string, first = snapshot(), error = "Couldn't save the sidebar layout.") {
    if (deletionBusy()) return;
    orderRead++;
    next = { ...next, pinned: completePins(next.pinned) };
    setLayout(next);
    const row = id ? rowFor(id) : undefined;
    if (row) {
      row.querySelector("a")?.focus({ preventScroll: true });
      reveal(row);
    }
    if (id) flip(first, id, true);
    setAnnouncement(message);
    void saves.submit({ layout: next, message, movedId: id, error });
  }

  function togglePin(id: string) {
    const name = agentsById().get(id)?.name ?? id;
    const wasPinned = pinned().has(id);
    save({
      ...layout(), agentIds: displayedIds(),
      pinned: wasPinned ? layout().pinned.filter((item) => item !== id) : [...orderedPins(), id],
    }, wasPinned ? `${name} unpinned.` : `${name} pinned to the top.`, id);
    const group = groupFor().get(id);
    if (wasPinned && group && !rowFor(id)) focusGroup(group.id);
  }

  function setGroupCollapsed(id: string, collapsed: boolean) {
    const next = new Set(collapsedGroups());
    if (collapsed) next.add(id);
    else next.delete(id);
    setCollapsedGroups(next);
    localStorage.setItem(collapsedGroupsKey, JSON.stringify([...next]));
  }

  function focusGroup(id: string) {
    queueMicrotask(() => list.querySelector<HTMLButtonElement>(`[data-group-heading="${id}"]`)?.focus({ preventScroll: true }));
  }

  function addGroup(agentId?: string) {
    if (agentsCollapsed()) setAgentsFolded(false);
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const fresh = { id, name: "New group", agentIds: agentId ? [agentId] : [] };
    setEditing({ id: fresh.id, fresh });
  }

  function finishRename(value: string | undefined, focus: boolean) {
    const edit = editing();
    if (!edit) return;
    const original = groups().find((group) => group.id === edit.id);
    const name = value?.trim().slice(0, 40) || original?.name;
    const next = groups().map((group) => group.id === edit.id && name ? { ...group, name } : group);
    setEditing(undefined);
    if (original && name && (edit.fresh ? value !== undefined || original.agentIds.length > 0 : original.name !== name)) {
      save({ ...layout(), agentIds: displayedIds(), groups: next },
        edit.fresh ? `${name} created.` : `${original.name} renamed to ${name}.`);
    }
    if (focus) focusGroup(edit.id);
  }

  function moveToGroup(id: string, destination?: SidebarGroup, relative?: RelativeAgent, first?: ReturnType<typeof snapshot>) {
    if (groupFor().get(id)?.id === destination?.id && !pinned().has(id)) return;
    if (destination && id !== props.selectedId) setGroupCollapsed(destination.id, false);
    const name = agentsById().get(id)?.name ?? id;
    save({
      ...layout(),
      agentIds: relative ? insertAgent(displayedIds().filter((item) => item !== id), id, relative) : displayedIds(),
      pinned: layout().pinned.filter((item) => item !== id),
      groups: changeGroup(layout().groups, id, destination?.id, relative),
    }, destination ? `${name} moved to ${destination.name}.` : `${name} moved back to the list.`, id, first);
  }

  function moveGroup(group: SidebarGroup, step: number) {
    const next = [...layout().groups];
    const from = next.findIndex((item) => item.id === group.id);
    const to = from + step;
    if (to < 0 || to >= next.length) return;
    next.splice(from, 1);
    next.splice(to, 0, group);
    save({ ...layout(), agentIds: displayedIds(), groups: next }, `${group.name} moved to position ${to + 1} of ${next.length}.`);
    focusGroup(group.id);
  }

  function ungroup(group: SidebarGroup) {
    setGroupCollapsed(group.id, false);
    save({ ...layout(), agentIds: displayedIds(), groups: layout().groups.filter((item) => item.id !== group.id) },
      `${group.name} ungrouped. Its agents moved back to the list.`, shownMembers(group)[0]);
  }

  onCleanup(saves.subscribe({
    ready,
    onAnnouncement: setAnnouncement,
    onSave({ layout: next, message, pending, failed }) {
      orderRead++;
      setPendingSaves(pending);
      if (saves.hasLayout()) setReady(true);
      if (pending || !failed) {
        setLayout(next);
        setAnnouncement(message);
        setSaveError(failed?.error ?? "");
        if (!failed) setError((previous) => previous === orderLoadError ? "" : previous);
        return;
      }
      const first = snapshot();
      const focused = document.activeElement;
      clearDrag();
      setLayout(next);
      if (focused instanceof HTMLAnchorElement && list.contains(focused)) focused.focus({ preventScroll: true });
      setAnnouncement(message);
      setSaveError(failed.error);
      if (failed.movedId) {
        const row = rowFor(failed.movedId);
        if (row) reveal(row);
        flip(first, failed.movedId, true);
      }
    },
  }));

  function positionDrag() {
    if (!press || !drag) return;
    const { pointerX: x, pointerY: y, id } = press;
    const { origin, card } = drag;
    const box = list.getBoundingClientRect();
    drag.left = Math.max(box.left, Math.min(origin.left + x - press.x, box.right - origin.width));
    drag.top = Math.max(box.top - 6, Math.min(origin.top + y - press.y, box.bottom - origin.height + 6));
    card.style.translate = `${drag.left - origin.left}px ${drag.top - origin.top}px`;
    const hit = (rect: DOMRect) => rect.width > 0 && rect.height > 0 &&
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    const roomTile = id.startsWith(roomPinPrefix);
    const previous = drop();
    let next: DropTarget | undefined;
    const rowTarget = (row: HTMLElement, after: boolean): DropTarget => {
      const rect = row.getBoundingClientRect();
      const tile = pinned().has(row.dataset.agentId!);
      const left = rect.left - box.left;
      const top = rect.top - box.top + list.scrollTop;
      return {
        kind: "row",
        relative: { id: row.dataset.agentId!, after },
        line: tile
          ? { x: left + (after ? rect.width : 0) - 1, y: top, width: 2, height: rect.height }
          : { x: left, y: top + (after ? rect.height : 0) - 1, width: rect.width, height: 2 },
      };
    };
    if (pinZone?.isConnected && hit(pinZone.getBoundingClientRect())) {
      next = { kind: "pin" };
    } else if (hit(box)) {
      const overShelf = pinShelf?.isConnected && hit(pinShelf.getBoundingClientRect());
      const groupTarget = !overShelf && !roomTile && Array.from(list.querySelectorAll<HTMLElement>("[data-group-drop]"))
        .find((element) => hit(element.getBoundingClientRect()));
      if (groupTarget) {
        next = { kind: "group", groupId: groupTarget.dataset.groupDrop! };
      } else {
        const peers = new Set(section(id));
        const direct = rows().find((row) => row.dataset.agentId !== id &&
          (!overShelf || pinShelf?.contains(row)) &&
          (!roomTile || pinned().has(row.dataset.agentId!)) && hit(row.getBoundingClientRect()));
        if (direct && (pinned().has(direct.dataset.agentId!) || !peers.has(direct.dataset.agentId!))) {
          const rect = direct.getBoundingClientRect();
          next = rowTarget(direct, pinned().has(direct.dataset.agentId!)
            ? x > rect.left + rect.width / 2 : y > rect.top + rect.height / 2);
        } else if (!pinned().has(id) && overShelf) {
          next = { kind: "pin" };
        } else if (!pinned().has(id)) {
          const siblings = rows().filter((row) => peers.has(row.dataset.agentId!));
          const from = siblings.indexOf(press.row);
          const center = drag.top + origin.height / 2;
          let to = from;
          siblings.forEach((row, index) => {
            const rect = row.getBoundingClientRect();
            const midpoint = rect.top + rect.height / 2;
            if ((index < from && index < to && center < midpoint) ||
                (index > from && center > midpoint)) to = index;
          });
          if (to !== from) next = rowTarget(siblings[to], to > from);
        }
      }
    }
    setDrop(next);
    const oldGroup = previous?.kind === "group" ? previous.groupId : undefined;
    const newGroup = next?.kind === "group" ? next.groupId : undefined;
    if (newGroup === oldGroup) return;
    clearTimeout(spring);
    if (newGroup && collapsedGroups().has(newGroup)) {
      spring = setTimeout(() => {
        setGroupCollapsed(newGroup, false);
        positionDrag();
      }, 650);
    }
  }

  function autoScroll() {
    if (!press || !drag) return;
    const box = list.getBoundingClientRect();
    const edge = 44;
    const shelf = pinShelf?.isConnected ? pinShelf.getBoundingClientRect() : undefined;
    const top = Math.max(box.top, shelf?.bottom ?? box.top);
    const overShelf = shelf && press.pointerX >= shelf.left && press.pointerX <= shelf.right &&
      press.pointerY >= Math.max(box.top, shelf.top) && press.pointerY < shelf.bottom;
    const above = top + edge - press.pointerY;
    const below = press.pointerY - (box.bottom - edge);
    const speed = above > 0 ? -Math.min(1, above / edge) : Math.min(1, Math.max(0, below / edge));
    const before = list.scrollTop;
    if (speed && !overShelf) list.scrollTop += speed * 12;
    if (list.scrollTop !== before) positionDrag();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function startDrag() {
    if (!press?.row.isConnected) return;
    const { row, pointerId } = press;
    props.dismissMenu();
    const origin = row.getBoundingClientRect();
    orderRead++;
    for (const item of rows()) animations.get(item)?.forEach((animation) => animation.cancel());
    const card = row.querySelector("a")!.cloneNode(true) as HTMLElement;
    card.classList.remove("active");
    card.classList.toggle("unread", row.classList.contains("unread"));
    card.classList.add("durable-agent-drag-card");
    if (pinned().has(press.id)) card.classList.add("durable-pinned-card");
    card.setAttribute("aria-hidden", "true");
    card.inert = true;
    Object.assign(card.style, { top: `${origin.top}px`, left: `${origin.left}px`, width: `${origin.width}px` });
    const cover = document.createElement("div");
    cover.className = "durable-agent-drag-cursor";
    cover.addEventListener("wheel", (event) => { list.scrollTop += event.deltaY; positionDrag(); }, { passive: true });
    document.body.append(cover, card);
    drag = { card, cover, origin, left: origin.left, top: origin.top, frame: 0 };
    suppressClick = true;
    row.setPointerCapture(pointerId);
    row.classList.add("is-source");
    setDragging(true);
    positionDrag();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function clearDrag() {
    const down = press;
    press = undefined;
    if (!drag || !down) return;
    const { card, cover, frame } = drag;
    drag = undefined;
    clearTimeout(spring);
    cancelAnimationFrame(frame);
    if (down.row.hasPointerCapture?.(down.pointerId)) down.row.releasePointerCapture(down.pointerId);
    card.remove();
    cover.remove();
    down.row.classList.remove("is-source");
    setDrop(undefined);
    setDragging(false);
  }

  function finishDrag(commit: boolean) {
    if (!drag || !press) {
      clearDrag();
      return;
    }
    const first = snapshot();
    const id = press.id;
    const target = drop();
    clearDrag();
    if (!commit || !target || (id.startsWith(roomPinPrefix) &&
      (target.kind !== "row" || !shownPins().includes(target.relative.id)))) {
      flip(first, id);
      return;
    }
    if (target.kind === "group") {
      const group = groups().find((item) => item.id === target.groupId);
      if (group) moveToGroup(id, group, undefined, first);
      return;
    }
    const relative = target.kind === "row" ? target.relative : undefined;
    if (target.kind === "pin" || (relative && pinned().has(relative.id) && !pinned().has(id))) {
      const name = agentsById().get(id)?.name ?? id;
      save({ ...layout(), agentIds: displayedIds(), pinned: insertAgent(orderedPins(), id, relative) },
        `${name} pinned to the top.`, id, first);
      return;
    }
    if (!relative) return;
    const ids = section(id);
    const from = ids.indexOf(id);
    const targetIndex = ids.indexOf(relative.id);
    if (targetIndex < 0) {
      moveToGroup(id, groupFor().get(relative.id), relative, first);
    } else {
      const edge = targetIndex + Number(relative.after);
      if (!move(id, edge - Number(from < edge), first)) flip(first, id);
    }
  }

  function pointerDown(event: PointerEvent, id: string, row: HTMLDivElement) {
    if (!ready() || event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary || press) return;
    press = { id, row, pointerId: event.pointerId, x: event.clientX, y: event.clientY, pointerX: event.clientX, pointerY: event.clientY };
  }

  function pointerMove(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    press.pointerX = event.clientX;
    press.pointerY = event.clientY;
    if (drag) positionDrag();
    else if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) startDrag();
  }

  const pointerUp = (event: PointerEvent) => {
    if (event.pointerId === press?.pointerId) finishDrag(true);
  };
  const pointerCancel = (event: PointerEvent) => {
    if (event.pointerId === press?.pointerId) finishDrag(false);
  };
  const windowBlur = () => finishDrag(false);
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !press) return;
    if (drag) event.preventDefault();
    finishDrag(false);
  };
  const resetClick = (event: PointerEvent) => { if (event.isPrimary && !press) suppressClick = false; };
  const ignoreDragClick = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointermove", pointerMove);
  window.addEventListener("pointerup", pointerUp);
  window.addEventListener("pointercancel", pointerCancel);
  window.addEventListener("blur", windowBlur);
  window.addEventListener("keydown", escape);
  window.addEventListener("pointerdown", resetClick, true);
  window.addEventListener("click", ignoreDragClick, true);
  createEffect(() => {
    displayed();
    if (press) finishDrag(false);
  });
  onCleanup(() => {
    clearDrag();
    window.removeEventListener("pointermove", pointerMove);
    window.removeEventListener("pointerup", pointerUp);
    window.removeEventListener("pointercancel", pointerCancel);
    window.removeEventListener("blur", windowBlur);
    window.removeEventListener("keydown", escape);
    window.removeEventListener("pointerdown", resetClick, true);
    window.removeEventListener("click", ignoreDragClick, true);
  });

  function renderAgent(id: string, tile = false) {
    const agent = () => agentsById().get(id);
    const name = () => agent()?.name ?? id;
    const gateway = () => agent()?.gateway;
    const protectedMain = () => !gateway() && mainAgent.latest?.mainAgentId === id;
    const gatewayTitle = () => {
      const host = gateway();
      return host ? `Runs on ${host} (linked gateway)` : undefined;
    };
    const index = () => section(id).indexOf(id);
    const entry = () => agentActivity(id);
    const timestamp = () => entry()?.lastMessageAt ?? entry()?.lastResponseAt ?? 0;
    const exit = () => agentExitPhase(id);
    const closing = () => exit()?.closing === true;
    const active = () => !!entry()?.running;
    const working = () => active() || closing();
    const thread = () => closing() ? exit()?.thread : entry()?.workingThread;
    // While the spinner fades, the dot stays as before the end of the run.
    const unread = createMemo((held: boolean) => closing() ? held : agentUnread(id, props.screen), false);
    const status = () => (active() ? (thread() ? `, Working in ${thread()}` : ", Working") : "")
      + (unread() ? ", New messages" : "");
    const subtitle = createMemo(() => {
      if (working()) return thread() ? { text: "Working in ", where: thread() } : { text: "Working…" };
      const activity = entry();
      if (activity?.threadReply) return { where: activity.threadReply.thread + ":", tail: " " + activity.threadReply.text };
      if (activity?.excerpt) return activity.ownExcerpt ? { who: "You:", tail: " " + activity.excerpt } : { text: activity.excerpt };
      return { text: agent()?.role?.trim() || agent()?.description || "" };
    });
    const selected = () => (opening() ?? props.selectedId) === id;
    let link!: HTMLAnchorElement;
    let openTileMenu: (() => void) | undefined;
    let held: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
    let heldMenu = false;
    const cancelHold = () => {
      clearTimeout(held?.timer);
      held = undefined;
    };
    onCleanup(cancelHold);
    return (
      <div class="session-row-wrap durable-agent-row" role="listitem" data-agent-id={id} classList={{
          "durable-pinned-tile": tile, unread: unread(), closing: closing(), released: exit()?.closing === false,
          "confirming-delete": confirming(id),
        }}
        onPointerEnter={() => {
          clearTimeout(dwell);
          dwell = setTimeout(() => prefetchAgent(id), 50);
        }}
        onPointerLeave={() => clearTimeout(dwell)}
        onPointerDown={(event) => {
          if (confirming(id) || deletionBusy() || (event.target as Element).closest(".session-actions")) return;
          prefetchAgent(id);
          if (event.pointerType === "touch") {
            if (!tile || !event.isPrimary) return;
            cancelHold();
            heldMenu = false;
            held = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
              heldMenu = true;
              openTileMenu?.();
              cancelHold();
            }, 500) };
          } else pointerDown(event, id, event.currentTarget);
        }}
        onPointerMove={(event) => {
          if (held && Math.hypot(held.x - event.clientX, held.y - event.clientY) > 8) cancelHold();
        }}
        onPointerUp={cancelHold} onPointerCancel={cancelHold}
      >
        <Show when={tile || !confirming(id)} fallback={renderConfirmation(id)}>
        <A ref={link} href={`/chat/${encodeURIComponent(id)}`} class="session-row durable-agent-link" classList={{ active: selected() }}
          aria-current={selected() ? "page" : undefined}
          title={tile ? [name(), [subtitle().text, subtitle().where, subtitle().tail].filter(Boolean).join(" "), timestamp() ? props.relativeTime(timestamp(), props.now) : ""].filter(Boolean).join(" · ") : name()}
          draggable={false}
          onFocus={() => prefetchAgent(id)}
          onClick={(event) => {
            if (heldMenu || confirming(id)) {
              heldMenu = false;
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            openAgent(event, id, agent()?.gateway ? { name: name(), gateway: agent()?.gateway } : undefined);
          }}
          onContextMenu={(event) => {
            if (!tile || confirming(id)) return;
            event.preventDefault();
            cancelHold();
            openTileMenu?.();
          }}
          onKeyDown={(event) => {
            if (confirming(id)) return;
            if (tile && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
              event.preventDefault();
              openTileMenu?.();
              return;
            }
            reorderWithKeyboard(event, id);
          }}
        >
          <span class="durable-agent-avatar" title={gatewayTitle()}>
            <span class="session-avatar"><AgentAvatarFill avatar={agent()?.avatar} agentId={id} draggable={false} state={active() ? "working" : "idle"} /></span>
            <Show when={working()}>
              <span class="durable-agent-energy" aria-hidden="true">
                <canvas ref={(canvas) => onCleanup(registerNova(canvas, list))} />
              </span>
            </Show>
          </span>
          <span class="durable-agent-copy">
            <span class="durable-agent-line">
              <span class="durable-agent-name" title={gatewayTitle()}>{name()}</span>
              <Show when={gateway()}>
                {(host) => <span class="remote-agent-mark durable-agent-gateway" aria-hidden="true" title={gatewayTitle()}>@{tile ? gatewayInitials(host()) : host()}</span>}
              </Show>
            </span>
            <Show when={gateway()}>{(host) => <span class="durable-agent-sr-only">, on {host()}</span>}</Show>
            <span class="durable-agent-description" aria-hidden={closing() || undefined}>
              {subtitle().text}
              <Show when={subtitle().where}>{(where) => <span class="durable-agent-where">{where()}</span>}</Show>
              <Show when={subtitle().who}>{(who) => <span class="durable-agent-who">{who()}</span>}</Show>
              {subtitle().tail}
            </span>
          </span>
          <span class="durable-agent-sr-only">{status()}</span>
          <span class="durable-agent-meta">
            <Show when={!unread() && !working() && timestamp() > 0}>
              <time class="durable-agent-time" dateTime={new Date(timestamp()).toISOString()}>{props.relativeTime(timestamp(), props.now)}</time>
            </Show>
            <Show when={unread()}><span class="durable-agent-dot" aria-hidden="true" /></Show>
          </span>
        </A>
        <props.Menu label={`${name()} menu`} anchor={tile ? () => link : undefined}
          openWith={tile ? (open) => { openTileMenu = open; } : undefined}>
          <button type="button" class="session-action" disabled={!ready()} onClick={() => togglePin(id)}>
            <Icon name={tile ? "pin-off" : "pin"} aria-hidden="true" />
            {tile ? "Unpin" : "Pin to top"}
          </button>
          <hr class="session-menu-separator" />
          <Show when={!tile}>
            <Show when={groups().length > 0}>
              <div class="durable-group-menu-label">Move to group</div>
              <For each={groups()}>{(group) => (
                <button class="session-action" type="button" disabled={!ready()} onClick={() => moveToGroup(id, group)}>
                  <Icon name="folder" aria-hidden="true" />
                  {group.name}
                  <Show when={groupFor().get(id)?.id === group.id}>
                    <Icon name="check" class="durable-group-check" aria-hidden="true" />
                    <span class="durable-agent-sr-only"> (current group)</span>
                  </Show>
                </button>
              )}</For>
            </Show>
            <Show when={groupFor().has(id)}>
              <button class="session-action" type="button" disabled={!ready()} onClick={() => moveToGroup(id)}>
                <Icon name="folder-minus" aria-hidden="true" />
                Remove from group
              </button>
            </Show>
            <button class="session-action" type="button" disabled={!ready()} onClick={() => addGroup(id)}>
              <Icon name="folder-plus" aria-hidden="true" />
              New group…
            </button>
            <hr class="session-menu-separator" />
          </Show>
          <button class="session-action" type="button" disabled={!ready() || index() === 0}
            onClick={() => void move(id, index() - 1)}>Move up</button>
          <button class="session-action" type="button" disabled={!ready() || index() === section(id).length - 1}
            onClick={() => void move(id, index() + 1)}>Move down</button>
          <Show when={agent()?.canDelete}>
            <hr class="session-menu-separator" />
            <button class="session-action durable-agent-delete-action" type="button"
              disabled={protectedMain() || deletionBusy() || pendingSaves() > 0} onClick={() => startDelete(id)}>
              <Icon name="trash" aria-hidden="true" />Delete agent…
            </button>
            <Show when={protectedMain()}>
              <p class="durable-agent-delete-note">{name()} is your main agent. Choose another main agent first.</p>
            </Show>
          </Show>
        </props.Menu>
        </Show>
        <Show when={!tile && deletion()?.id === id && deletion()?.phase === "failed"}>{renderDeleteError(id)}</Show>
      </div>
    );
  }

  function renderGroup(id: string) {
    const group = () => groups().find((item) => item.id === id)!;
    const index = () => groups().findIndex((item) => item.id === id);
    const members = () => visibleMembers(group());
    const rows = () => shownMembers(group());
    const collapsed = () => collapsedGroups().has(id);
    const dropInto = () => {
      const target = drop();
      return target?.kind === "group" && target.groupId === id;
    };
    const working = () => members().some((member) => agentActivity(member)?.running);
    const news = () => members().filter((member) => agentUnread(member, props.screen)).length;
    const bodyId = createUniqueId();
    const chevron = () => <Icon name="chevron-down" size={13} class="durable-group-chevron" aria-hidden="true" />;
    const rename = () => setEditing({ id });
    return (
      <section class="durable-agent-group" aria-label={group().name} classList={{ collapsed: collapsed() }}>
        <div class="durable-group-header" classList={{ "durable-drop-into": dropInto() }}>
          <Show when={editing()?.id === id} fallback={
            <>
              <button
                type="button" class="durable-group-heading" data-group-heading={id} data-group-drop={id}
                aria-expanded={!collapsed()} aria-controls={bodyId}
                onClick={() => setGroupCollapsed(id, !collapsed())} onDblClick={rename}
              >
                {chevron()}
                <span class="durable-group-name">{group().name}</span>
                <Show when={collapsed()}>
                  <span class="durable-group-status" aria-hidden="true">
                    <span class="durable-group-faces">
                      <For each={members().slice(0, 3)}>{(member) => (
                        <span class="session-avatar"><AgentAvatarFill avatar={agentsById().get(member)?.avatar} agentId={member} draggable={false} /></span>
                      )}</For>
                      <Show when={members().length > 3}>
                        <span class="durable-group-more">+{members().length - 3}</span>
                      </Show>
                    </span>
                    <Show when={working()} fallback={<Show when={news()}><span class="durable-agent-dot" /></Show>}>
                      <span class="durable-agent-energy"><canvas ref={(canvas) => onCleanup(registerNova(canvas, list))} /></span>
                    </Show>
                  </span>
                  <span class="durable-agent-sr-only">
                    {working() ? ", an agent is working" : ""}{news() ? `, ${news()} with new messages` : ""}
                  </span>
                </Show>
              </button>
              <props.Menu label={`${group().name} group menu`}>
                <button class="session-action" type="button" onClick={rename}>Rename</button>
                <button class="session-action" type="button" disabled={index() <= 0} onClick={() => moveGroup(group(), -1)}>Move group up</button>
                <button class="session-action" type="button" disabled={index() === groups().length - 1} onClick={() => moveGroup(group(), 1)}>Move group down</button>
                <hr class="session-menu-separator" />
                <button class="session-action" type="button" title="The agents stay; they move back to the list." onClick={() => ungroup(group())}>Ungroup</button>
              </props.Menu>
            </>
          }>
            <div class="durable-group-heading" data-group-drop={id}>
              {chevron()}
              <input
                class="durable-group-rename" aria-label="Group name" maxLength={40} value={group().name}
                ref={(input) => queueMicrotask(() => { input.focus(); input.select(); })}
                onBlur={(event) => { if (editing()?.id === id) finishRename(event.currentTarget.value, false); }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" && event.key !== "Enter") return;
                  event.preventDefault();
                  event.stopPropagation();
                  finishRename(event.key === "Enter" ? event.currentTarget.value : undefined, true);
                }}
              />
            </div>
          </Show>
        </div>
        <div id={bodyId} class="durable-group-body">
          <For each={collapsed() ? rows().filter((member) => member === props.selectedId) : rows()}>
            {(member) => renderAgent(member)}
          </For>
          <Show when={!collapsed() && members().length === 0}>
            <div class="durable-group-empty" data-group-drop={id}>Empty. Drag agents here, or use ⋯ on an agent.</div>
          </Show>
        </div>
      </section>
    );
  }

  return (
    <section class="sidebar-sessions durable-agent-list" aria-label="Your agents" aria-busy={agents.loading}>
      <span class="durable-agent-sr-only" id={hintId}>Drag a tile, or press Option and the up or down arrow, to reorder.</span>
      <span class="durable-agent-sr-only" role="status" aria-live="polite">{announcement()}</span>
      <Show when={dragging() && shownPins().length === 0}>
        <div class="durable-pin-zone" classList={{ "durable-drop-into": drop()?.kind === "pin" }} ref={pinZone}>
          <Icon name="pin" aria-hidden="true" />Drop here to pin
        </div>
      </Show>
      <div class="sessions-list" classList={{ "is-dragging": dragging() }}
        role="list" aria-describedby={hintId} aria-busy={pendingSaves() > 0} ref={list}
        onScroll={() => putCached(scrollKey, list.scrollTop)}>
        <Show when={shownPins().length > 0}>
          <section class="durable-pinned-shelf" aria-label="Pinned" ref={pinShelf}>
            <For each={shownPins()}>{(id, index) => <>
              {id.startsWith(roomPinPrefix) ? renderRoom(id, true) : renderAgent(id, true)}
              <Show when={(() => {
                const item = deletion();
                const pins = shownPins();
                const target = item ? pins.indexOf(item.id) : -1;
                return target >= 0 && index() === Math.min(Math.floor(target / 4) * 4 + 3, pins.length - 1) ? item?.id : undefined;
              })()} keyed>{(feedbackId) => (
                <Show when={deletion()?.phase === "failed"} fallback={renderConfirmation(feedbackId)}>
                  {renderDeleteError(feedbackId)}
                </Show>
              )}</Show>
            </>}</For>
          </section>
        </Show>
        <div class="durable-agent-heading durable-rooms-heading">
          <h2>
            <button type="button" class="durable-section-toggle" aria-expanded={!roomsCollapsed()} onClick={toggleRooms}>
              <Icon name="chevron-down" size={14} class="durable-group-chevron" aria-hidden="true" />
              Rooms
            </button>
          </h2>
          <Show when={rooms().size > 0}>
            <button class="durable-section-add" type="button" aria-label="New room" onClick={() => setCreatingRoom(true)}>
              <Icon name="plus" aria-hidden="true" />
            </button>
          </Show>
        </div>
        <Show when={showEmptyRooms() && !roomsCollapsed()}>
          <SidebarEmptyRow text={anyMultiUser()
            ? "No rooms yet. A room is one chat for people and agents."
            : "No rooms yet. A room is one chat with several agents."}>
            <Button size="sm" icon="plus" onClick={() => setCreatingRoom(true)}>New room</Button>
          </SidebarEmptyRow>
        </Show>
        <For each={unpinnedRoomPaths()}>{(room) => renderRoom(room)}</For>
        <div class="durable-agent-heading durable-agents-heading">
          <h2>
            <button type="button" class="durable-section-toggle" aria-expanded={!agentsCollapsed()} onClick={() => setAgentsFolded(!agentsCollapsed())}>
              <Icon name="chevron-down" size={14} class="durable-group-chevron" aria-hidden="true" />
              Agents
            </button>
          </h2>
          <props.Menu label="New agent or group" trigger={<Icon name="plus" aria-hidden="true" />}>
            <Show when={canCreateAgent()}>
              <A class="session-action" href="/agents/new"><Icon name="user-plus" aria-hidden="true" />New agent</A>
            </Show>
            <button class="session-action" type="button" disabled={!ready()} onClick={() => addGroup()}>
              <Icon name="folder-plus" aria-hidden="true" />New group
            </button>
          </props.Menu>
        </div>
        <Show when={saveError() || error()}>{(message) =>
          <div role="alert" class="durable-agent-error">{message()}</div>
        }</Show>
        <Show when={agentsCollapsed()} fallback={<>
          <Show when={agentsLoadFailed()}>
            <SidebarEmptyRow role="alert" icon="cloud-off" text="Couldn’t load your agents.">
              <Button size="sm" icon="rotate-cw" onClick={refreshAgents}>Try again</Button>
            </SidebarEmptyRow>
          </Show>
          <Show when={!agentsLoadFailed() && agentsLoaded() && agentList().length === 0}>
            <SidebarEmptyRow text="No agents yet. An agent has its own memory, tools and chat.">
              <Show when={canCreateAgent()}>
                <ButtonLink size="sm" icon="plus" href="/agents/new">New agent</ButtonLink>
              </Show>
            </SidebarEmptyRow>
          </Show>
          <For each={ungrouped()}>{(id) => renderAgent(id)}</For>
          <For each={groups().map((group) => group.id)}>{renderGroup}</For>
        </>}>
          <For each={displayedIds().filter((id) => id === props.selectedId && !pinned().has(id))}>
            {(id) => renderAgent(id)}
          </For>
        </Show>
        <Show when={(() => { const target = drop(); return target?.kind === "row" && target.line; })()}>{(line) => (
          <span class="durable-agent-drop-line" aria-hidden="true"
            style={{ left: `${line().x}px`, top: `${line().y}px`, width: `${line().width}px`, height: `${line().height}px` }} />
        )}</Show>
      </div>
      <Show when={deletingRoom()}>{(target) =>
        <ConfirmDialog title="Delete room?" description="This permanently deletes the room and all its history."
          confirmLabel="Delete room" danger error={deleteRoomError()}
          onCancel={() => setDeletingRoom(undefined)} onConfirm={() => confirmRoomDeletion(target())} />
      }</Show>
      <Show when={creatingRoom()}>
        <Suspense>
          <LazyNewRoomDialog agents={agentList()} onClose={() => setCreatingRoom(false)} onCreate={(room) => {
            setCreatingRoom(false);
            void refreshRooms();
            navigate(roomHref(room));
            props.onSelect?.();
          }} />
        </Suspense>
      </Show>
    </section>
  );
}
