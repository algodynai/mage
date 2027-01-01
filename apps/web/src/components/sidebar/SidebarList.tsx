/*
 * The one list of the sidebar: pins, the New row, then items and groups in the order of the arrangement.
 * It works on items and groups only. A source owns what is special to its kind.
 */
import { A, useIsRouting, useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { peekCached, putCached } from "../../api/cache";
import { addGroup, groupKey, move, orderedGroups, pin, renameGroup, step, ungroup, unpin, type Arrangement, type ArrangementGroup, type List, type View } from "../../lib/arrangement";
import { registerNova } from "../../lib/nova";
import { stripBase } from "../../lib/path";
import { sidebarArrangement } from "../../lib/sidebar-arrangement";
import { Icon, type IconName } from "../ui/Icon";
import type { SidebarEntry, SidebarHost, SidebarItem, SidebarSourceFactory } from "./items";
import { EntryMenu } from "./EntryMenu";
import "../DurableAgentList.css";
import "../RemoteAgentMark.css";

export type SidebarMenuProps = {
  label: string;
  children: JSX.Element;
  trigger?: JSX.Element;
  /** Gives the way to open the menu at an item: at the pointer `at`, else by the item. */
  openWith?: (open: OpenMenu) => void;
  /** No button: the menu opens only at its item. */
  noTrigger?: boolean;
  /** The look and the place of the menus of the one list. */
  list?: boolean;
};
type OpenMenu = (item: HTMLElement, at?: { x: number; y: number }) => void;

type Press = {
  key: string; row: HTMLElement; touch: boolean; pointerId: number; x: number; y: number; pointerX: number; pointerY: number;
  open?: OpenMenu;
  /** A finger stayed on the item: a release without a move opens its menu. */
  held?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
/** A lifted item. It moves when the pointer goes on; then the marks show. */
type Drag = { card: HTMLElement; cover?: HTMLElement; moving: boolean; left: number; top: number; frame: number };
type Line = { x: number; y: number; width: number; height: number };
/** Where a drag goes: the list, the keys that it then has, and the mark that shows it. */
type Drop = { to: List; order: string[]; line?: Line; into?: string };

const scrollKey = "agents-scroll";
const collapsedGroupsKey = "mage:collapsed-agent-groups";
const orderLoadError = "Agent order could not be loaded.";
const isGroup = (key: string) => key.startsWith(groupKey(""));
const groupId = (key: string) => key.slice(groupKey("").length);
const groupHref = (id: string) => "/groups/" + encodeURIComponent(id);
/** The part of an item that a press, a menu and the focus act on. The arrow of a group is not one. */
const itemControl = "a.session-row, button.session-row, a.durable-group-link";

function readCollapsedGroups(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(collapsedGroupsKey) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function SidebarList(props: {
  label: string;
  sources: SidebarSourceFactory[];
  Menu: (props: SidebarMenuProps) => JSX.Element;
  dismissMenu: () => void;
}) {
  const location = useLocation();
  const routing = useIsRouting();
  const navigate = useNavigate();
  const pageOpen = (id: string) => stripBase(location.pathname) === groupHref(id);
  let root!: HTMLElement;
  let list!: HTMLDivElement;
  const saves = sidebarArrangement();
  const initialSave = saves.current();
  const [layout, setLayout] = createSignal(initialSave.arrangement);
  const [error, setError] = createSignal("");
  const [saveError, setSaveError] = createSignal(initialSave.failed?.error ?? "");
  const [announcement, setAnnouncement] = createSignal(initialSave.message);
  const [ready, setReady] = createSignal(initialSave.pending > 0);
  const [pendingSaves, setPendingSaves] = createSignal(initialSave.pending);
  const [locked, setLocked] = createSignal(false);
  const [collapsedGroups, setCollapsedGroups] = createSignal(readCollapsedGroups());
  const [editing, setEditing] = createSignal<{ id: string; fresh?: { name: string; member?: string } }>();
  const hintId = createUniqueId();
  const [renamingItem, setRenamingItem] = createSignal<string>();

  const [dragging, setDragging] = createSignal(false);
  const [drop, setDrop] = createSignal<Drop>();
  let pinZone: HTMLDivElement | undefined;
  let pinShelf: HTMLElement | undefined;
  let press: Press | undefined;
  let drag: Drag | undefined;
  let spring: ReturnType<typeof setTimeout> | undefined;
  let suppressClick = false;
  /** The release of a held finger must not reach the page as a tap. */
  let swallowTouch = false;
  /** Groups that a held drag opened. A cancelled drag closes them again. */
  let sprung: string[] = [];
  const animations = new WeakMap<HTMLElement, Animation[]>();

  const host: SidebarHost = {
    root: () => root,
    saving: () => pendingSaves() > 0,
    lock: setLocked,
    leave,
    forget: (key) => saves.remove(key),
    focus: (key) => queueMicrotask(() => focusRow(key)),
    announce: setAnnouncement,
    dismissMenu: () => props.dismissMenu(),
    refresh: () => void refreshOrder(),
  };
  const sources = props.sources.map((source) => source(host));
  const keys = createMemo(() => sources.flatMap((source) => source.keys()));
  const available = createMemo(() => new Set(keys()));
  const itemOf = (key: string): SidebarItem | undefined => {
    for (const source of sources) {
      const item = source.item(key);
      if (item) return item;
    }
  };

  /** The saved arrangement, and a new group that waits for its name. */
  const drawn = createMemo((): Arrangement => {
    const edit = editing();
    return edit?.fresh ? addGroup(layout(), { id: edit.id, name: edit.fresh.name }, edit.fresh.member) : layout();
  });
  const groups = createMemo(() => new Map(orderedGroups(drawn()).map((group) => [group.id, group])));
  const exists = (key: string) => isGroup(key) ? groups().has(groupId(key)) : available().has(key);
  const pins = createMemo(() => drawn().pinned.filter(exists));
  const pinned = createMemo(() => new Set(pins()));
  const membersOf = (id: string) => groups().get(id)?.items.filter((key) => available().has(key)) ?? [];
  /** The text for a group that has only items that a source holds back. */
  const heldBack = (keys: string[]) => {
    const texts = keys.map((key) => sources.map((source) => source.heldBack?.(key)).find(Boolean));
    return texts.every(Boolean) ? texts[0] : undefined;
  };
  const shownMembers = (id: string) => membersOf(id).filter((key) => !pinned().has(key));
  const holder = createMemo(() => new Map([...groups().values()].flatMap((group) =>
    group.items.map((key) => [key, group] as const))));
  const top = createMemo(() => {
    const placed = new Set(drawn().items);
    // An item without a place is first, so that a new one is in view.
    const unplaced = [...[...groups().keys()].map(groupKey), ...keys()].filter((key) => !placed.has(key));
    return [...unplaced, ...drawn().items.filter(exists)].filter((key) => !pinned().has(key) && !holder().has(key));
  });
  const topKeys = createMemo(() => top(), [], {
    equals: (before, after) => before.length === after.length && before.every((key, index) => key === after[index]),
  });

  const rowFor = (key: string) =>
    Array.from(root.querySelectorAll<HTMLElement>("[data-key]")).find((row) => row.dataset.key === key);
  const focusRow = (key: string) => rowFor(key)?.querySelector<HTMLElement>("a, button:not(.durable-group-arrow)")?.focus({ preventScroll: true });

  async function refreshOrder() {
    if (drag || locked()) return;
    try {
      await saves.read();
    } catch {
      setError(orderLoadError);
    }
  }

  // A listed item without a place can be new, or its gateway was slow. Read again, once for each key.
  const reread = new Set<string>();
  createEffect(() => {
    if (!ready() || pendingSaves() || locked() || dragging()) return;
    const placed = new Set(layout().items);
    const unknown = keys().filter((key) => !placed.has(key) && !reread.has(key));
    if (!unknown.length) return;
    for (const key of unknown) reread.add(key);
    void untrack(refreshOrder);
  });

  onCleanup(saves.subscribe(({ arrangement: next, message, pending, failed }, cause) => {
    setPendingSaves(pending);
    if (saves.answered()) setReady(true);
    if (cause === "read") {
      setLayout(next);
      setError((previous) => previous === orderLoadError ? "" : previous);
      return;
    }
    // A failed save puts the row back: a held drag ends, and the focus stays on its row.
    const back = !pending && failed;
    const first = back ? snapshot() : undefined;
    const focused = document.activeElement;
    const hadFocus = !!focused && root.contains(focused);
    if (back) clearDrag();
    setLayout(next);
    setAnnouncement(message);
    setSaveError(failed?.error ?? "");
    if (!failed) setError((previous) => previous === orderLoadError ? "" : previous);
    if (!first) return;
    // The rollback can draw the row again: then the new one gets the focus.
    if (focused instanceof HTMLElement && root.contains(focused)) focused.focus({ preventScroll: true });
    else if (hadFocus && failed && failed.movedId) focusRow(failed.movedId);
    if (failed && failed.movedId) flip(first, failed.movedId, true);
  }));
  const onFocus = () => void refreshOrder();
  window.addEventListener("focus", onFocus);
  onCleanup(() => window.removeEventListener("focus", onFocus));
  onMount(() => { list.scrollTop = peekCached<number>(scrollKey) ?? 0; });
  void refreshOrder();

  function setGroupCollapsed(id: string, collapsed: boolean) {
    const next = new Set(collapsedGroups());
    if (collapsed) next.add(id);
    else next.delete(id);
    setCollapsedGroups(next);
    localStorage.setItem(collapsedGroupsKey, JSON.stringify([...next]));
  }

  function newGroup(member?: string) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    setEditing({ id, fresh: { name: "New group", member } });
  }

  const nameOf = (key: string) => (isGroup(key) ? groups().get(groupId(key))?.name : itemOf(key)?.name) ?? key;
  const view = (): View => ({
    pinned: pins(), top: topKeys(),
    groups: Object.fromEntries([...groups().keys()].map((id) => [id, shownMembers(id)])),
  });
  const listOf = (key: string): List => pinned().has(key) ? "pinned" : { group: holder().get(key)?.id };
  const keysOf = (to: List) => to === "pinned" ? pins() : to.group === undefined ? topKeys() : shownMembers(to.group);

  function save(change: (current: Arrangement) => Arrangement, message: string, error: string, key?: string, first = snapshot()) {
    void saves.change(change, { message, error, movedId: key });
    if (!key) return;
    focusRow(key);
    rowFor(key)?.scrollIntoView?.({ block: "nearest" });
    flip(first, key, true);
  }

  /** Puts `key` in the list `to`, which then has the keys of `order`. */
  function place(key: string, to: List, order: string[], message?: string, first?: ReturnType<typeof snapshot>) {
    const name = nameOf(key);
    const group = to !== "pinned" && to.group !== undefined ? groups().get(to.group) : undefined;
    const position = `${name} moved to position ${order.indexOf(key) + 1} of ${order.length}${group ? ` in ${group.name}` : ""}.`;
    save((current) => move(current, key, to, order), message ?? position,
      `Couldn't save the new order. ${name} went back to its place.`, key, first);
  }

  const rows = () => Array.from(root.querySelectorAll<HTMLElement>("[data-key]"));
  const snapshot = () => {
    const positions = new Map<string, { top: number; left: number }>(
      rows().map((row) => [row.dataset.key!, row.getBoundingClientRect()]),
    );
    if (press && drag) positions.set(press.key, { top: drag.top, left: drag.left });
    return positions;
  };

  function flip(first: ReturnType<typeof snapshot>, key: string, landed = false) {
    const elements = rows();
    const styles = getComputedStyle(list);
    const motion = (name: "shift" | "land") => ({
      duration: parseFloat(styles.getPropertyValue(`--t-${name}`)) || 0,
      easing: styles.getPropertyValue(`--ease-${name}`) || "ease",
    });
    const shift = motion("shift");
    const land = motion("land");
    for (const row of elements) animations.get(row)?.forEach((animation) => animation.cancel());
    const lead = rowFor(key);
    if (landed) lead?.classList.remove("landed");
    const distances = elements.map((row) => {
      const now = row.getBoundingClientRect();
      const before = first.get(row.dataset.key!) ?? now;
      return { x: before.left - now.left, y: before.top - now.top };
    });
    elements.forEach((row, index) => {
      const delta = distances[index]!;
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
      const link = row === lead && row.querySelector("a.session-row");
      if (link) {
        running.push(link.animate([
          { transform: "scale(var(--lift-scale))", backgroundColor: "var(--dnd-lift-bg)", boxShadow: "var(--dnd-lift-shadow)" },
          { transform: "scale(1)", backgroundColor: getComputedStyle(link).backgroundColor, boxShadow: "none" },
        ], land));
      }
      if (running.length) animations.set(row, running);
    });
    if (landed) lead?.classList.add("landed");
  }

  function leave(key: string, accept: (key: string) => boolean, gone: (neighbour?: string) => void) {
    const row = rowFor(key);
    const order = rows().map((item) => item.dataset.key!).filter((other) => other === key || accept(other));
    const index = order.indexOf(key);
    const neighbour = index < 0 ? undefined : order[index + 1] ?? order[index - 1];
    if (row?.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const feedback = pinShelf?.querySelector<HTMLElement>(":scope > .durable-agent-confirm");
      void Promise.allSettled((feedback ? [row, feedback] : [row]).map((element) => {
        element.classList.add("durable-agent-leaving");
        return element.animate(
          [{ height: element.getBoundingClientRect().height + "px", opacity: 1 }, { height: "0px", opacity: 0 }],
          { duration: 200, easing: "ease-out", fill: "forwards" },
        ).finished;
      })).then(() => gone(neighbour));
    } else gone(neighbour);
  }

  function dropAt(x: number, y: number): Drop | undefined {
    const key = press!.key;
    const hit = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const lower = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return y > rect.top + rect.height / 2;
    };
    const at = (to: List, relative?: string, after = false, line?: Line): Drop | undefined => {
      const current = keysOf(to);
      const order = current.filter((other) => other !== key);
      const index = relative === undefined ? order.length : order.indexOf(relative) + Number(after);
      order.splice(index, 0, key);
      const list = listOf(key);
      const same = list === "pinned" ? to === "pinned" : to !== "pinned" && to.group === list.group;
      if (same && order.every((other, position) => other === current[position])) return;
      return { to, order, line };
    };
    const beside = (to: List, row: HTMLElement, relative: string, after: boolean) => {
      const rect = row.getBoundingClientRect();
      const line = to === "pinned"
        ? { x: rect.left + (after ? rect.width : 0) - 1, y: rect.top, width: 2, height: rect.height }
        : { x: rect.left + 8, y: rect.top + (after ? rect.height : 0) - 1, width: rect.width - 16, height: 2 };
      return at(to, relative, after, line);
    };
    const into = (id: string): Drop | undefined => {
      if (holder().get(key)?.id === id && !pinned().has(key)) return;
      const target = at({ group: id });
      return target && { ...target, into: id };
    };

    if (pinZone?.isConnected && hit(pinZone)) return at("pinned");
    // A tile that the scrolled pin area hides takes no drop. Without layout the area has no size.
    const clipped = pinShelf && pinShelf.getBoundingClientRect().height > 0 && !hit(pinShelf);
    const tiles = pinShelf?.isConnected && !clipped ? Array.from(pinShelf.querySelectorAll<HTMLElement>("[data-key]")) : [];
    const tile = tiles.find((row) => row.dataset.key !== key && hit(row));
    if (tile || (pinShelf?.isConnected && hit(pinShelf))) {
      if (tile) {
        const rect = tile.getBoundingClientRect();
        return beside("pinned", tile, tile.dataset.key!, x > rect.left + rect.width / 2);
      }
      return pinned().has(key) ? undefined : at("pinned");
    }
    if (!hit(list)) return;

    const moving = isGroup(key);
    const sectionOf = (element: Element) => element.closest<HTMLElement>("[data-group]");
    const beforeOrAfterGroup = (section: HTMLElement) => {
      const id = section.dataset.group!;
      return id === groupId(key) ? undefined : beside({}, section, groupKey(id), lower(section));
    };
    const empty = !moving && Array.from(list.querySelectorAll<HTMLElement>(".durable-group-empty")).find(hit);
    if (empty) return into(sectionOf(empty)!.dataset.group!);
    const listed = Array.from(list.querySelectorAll<HTMLElement>("[data-key]"));
    const row = listed.find((element) => element.dataset.key !== key && hit(element));
    if (row) {
      const rowKey = row.dataset.key!;
      const section = sectionOf(row);
      if (moving) return section ? beforeOrAfterGroup(section) : beside({}, row, rowKey, lower(row));
      if (isGroup(rowKey)) {
        const rect = row.getBoundingClientRect();
        return y < rect.top + rect.height / 4 ? beside({}, row, rowKey, false) : into(groupId(rowKey));
      }
      return beside(section ? { group: section.dataset.group } : {}, row, rowKey, lower(row));
    }
    const section = moving && Array.from(list.querySelectorAll<HTMLElement>("[data-group]")).find(hit);
    if (section) return beforeOrAfterGroup(section);
    // Below the last row, the drop goes to the end of the list.
    const last = listed.at(-1);
    return !last || y > last.getBoundingClientRect().bottom ? at({}) : undefined;
  }

  function positionCard() {
    if (!press || !drag) return;
    const { pointerX: x, pointerY: y, touch } = press;
    const { card } = drag;
    // The card is beside the pointer. A finger would hide it, so there it is above the finger, inside the window.
    drag.left = touch ? Math.max(8, Math.min(x - card.offsetWidth / 2, window.innerWidth - card.offsetWidth - 8)) : x + 14;
    drag.top = touch ? Math.max(8, y - card.offsetHeight - 24) : y + 8;
    Object.assign(card.style, { left: `${drag.left}px`, top: `${drag.top}px` });
  }

  function positionDrag() {
    if (!press || !drag) return;
    const { pointerX: x, pointerY: y } = press;
    positionCard();
    const previous = drop();
    const next = dropAt(x, y);
    setDrop(next);
    if (next?.into === previous?.into) return;
    clearTimeout(spring);
    const held = next?.into;
    if (held && collapsedGroups().has(held)) {
      spring = setTimeout(() => {
        sprung.push(held);
        setGroupCollapsed(held, false);
        positionDrag();
      }, 550);
    }
  }

  function autoScroll() {
    if (!press || !drag) return;
    const box = list.getBoundingClientRect();
    const edge = 44;
    const above = box.top + edge - press.pointerY;
    const below = press.pointerY - (box.bottom - edge);
    const speed = press.pointerY < box.top ? 0
      : above > 0 ? -Math.min(1, above / edge) : Math.min(1, Math.max(0, below / edge));
    const before = list.scrollTop;
    if (speed) list.scrollTop += speed * 12;
    if (list.scrollTop !== before) positionDrag();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  /** Takes the item up: the card shows, and the row fades. */
  function lift() {
    if (!press?.row.isConnected) return;
    const { row, pointerId, key, touch } = press;
    props.dismissMenu();
    saves.hold();
    for (const item of rows()) animations.get(item)?.forEach((animation) => animation.cancel());
    const card = row.querySelector("a.session-row, button.session-row, .durable-group-heading, div.session-row")!.cloneNode(true) as HTMLElement;
    // The card shows the face, the name and the gateway.
    card.querySelectorAll(".durable-agent-description, .durable-agent-meta, .durable-agent-energy, .durable-group-status, .durable-agent-sr-only")
      .forEach((element) => element.remove());
    card.classList.remove("active", "open");
    card.classList.add("durable-agent-drag-card");
    if (pinned().has(key)) card.classList.add("durable-pinned-card");
    card.setAttribute("aria-hidden", "true");
    card.inert = true;
    let cover: HTMLElement | undefined;
    if (!touch) {
      cover = document.createElement("div");
      cover.className = "durable-agent-drag-cursor";
      cover.addEventListener("wheel", (event) => { list.scrollTop += event.deltaY; positionDrag(); }, { passive: true });
      document.body.append(cover);
    }
    document.body.append(card);
    drag = { card, cover, moving: false, left: 0, top: 0, frame: 0 };
    suppressClick = true;
    row.setPointerCapture?.(pointerId);
    row.classList.add("is-source");
    positionCard();
  }

  function startMoving() {
    if (!drag) return;
    drag.moving = true;
    setDragging(true);
    positionDrag();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  /** At the end of the hold of a finger. */
  function hold() {
    if (!press?.row.isConnected) return;
    press.held = true;
    suppressClick = true;
    swallowTouch = true;
    if (ready() && !locked()) {
      navigator.vibrate?.(8);
      lift();
    }
  }

  function clearDrag() {
    const down = press;
    press = undefined;
    clearTimeout(down?.timer);
    if (!drag || !down) return;
    const { card, cover, frame } = drag;
    drag = undefined;
    clearTimeout(spring);
    cancelAnimationFrame(frame);
    if (down.row.hasPointerCapture?.(down.pointerId)) down.row.releasePointerCapture(down.pointerId);
    card.remove();
    cover?.remove();
    down.row.classList.remove("is-source");
    setDrop(undefined);
    setDragging(false);
  }

  function cancelSpring() {
    for (const id of sprung) setGroupCollapsed(id, true);
    sprung = [];
  }

  function finishDrag(commit: boolean) {
    if (!drag || !press) {
      clearDrag();
      return;
    }
    const first = snapshot();
    const key = press.key;
    const target = drop();
    clearDrag();
    if (!commit || !target) {
      cancelSpring();
      flip(first, key);
      return;
    }
    sprung = [];
    const name = nameOf(key);
    if (target.into !== undefined) {
      place(key, target.to, target.order, `${name} moved to ${groups().get(target.into)!.name}.`, first);
    } else if (target.to === "pinned" && !pinned().has(key)) {
      save((current) => move(current, key, "pinned", target.order), `${name} pinned to the top.`,
        `Couldn't save the pin. ${name} went back to its place.`, key, first);
    } else place(key, target.to, target.order, undefined, first);
  }

  function pointerDown(event: PointerEvent, key: string, row: HTMLElement, open: OpenMenu | undefined) {
    const touch = event.pointerType === "touch";
    // A finger can open the menu while nothing can be moved. A mouse press only starts a move.
    if (!touch && (event.pointerType !== "mouse" || !ready() || locked())) return;
    if (event.button !== 0 || !event.isPrimary || press) return;
    const target = event.target as Element;
    // The menu is elsewhere in the page.
    if (!row.contains(target) || target.closest(".session-actions, .durable-agent-delete-error, .durable-group-arrow, input")) return;
    press = { key, row, open, touch, pointerId: event.pointerId, x: event.clientX, y: event.clientY, pointerX: event.clientX, pointerY: event.clientY };
    if (touch) press.timer = setTimeout(hold, 300);
  }

  const pointerMove = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    press.pointerX = event.clientX;
    press.pointerY = event.clientY;
    if (drag?.moving) return positionDrag();
    const far = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    if (!press.touch) {
      if (far <= 4) return;
      lift();
      startMoving();
    } else if (far > 8) {
      // Before the hold ends, the finger scrolls the list.
      if (!press.held) clearDrag();
      else startMoving();
    }
  };
  const pointerUp = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.pointerId) return;
    if (!press.held || drag?.moving) return finishDrag(true);
    const { row, open } = press;
    clearDrag();
    const item = row.querySelector<HTMLElement>(itemControl);
    if (item) open?.(item);
  };
  const pointerCancel = (event: PointerEvent) => { if (event.pointerId === press?.pointerId) finishDrag(false); };
  /** Ends the hold or the drag, and changes nothing. A release that follows is no tap. */
  function abort() {
    if (press?.touch) suppressClick = swallowTouch = true;
    finishDrag(false);
  }
  /** A second finger ends a hold or a drag. */
  const secondFinger = (event: PointerEvent) => {
    if (press?.touch && event.pointerType === "touch" && event.pointerId !== press.pointerId) abort();
  };
  // A browser does not read a change of `touch-action` during a touch, so the event itself must stop the scroll.
  const touchMove = (event: TouchEvent) => { if (press?.touch && drag && event.cancelable) event.preventDefault(); };
  const touchEnd = (event: TouchEvent) => {
    if (swallowTouch && event.cancelable) event.preventDefault();
    swallowTouch = false;
  };
  // A browser that sends mouse events after a held touch must not close the new menu.
  const ignoreDragMouse = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const windowBlur = () => abort();
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !press) return;
    if (drag) event.preventDefault();
    abort();
  };
  // A new touch is a new tap: a cancelled one has no release to swallow.
  const resetClick = (event: PointerEvent) => { if (event.isPrimary && !press) suppressClick = swallowTouch = false; };
  const ignoreDragClick = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointermove", pointerMove);
  window.addEventListener("pointerup", pointerUp);
  window.addEventListener("pointercancel", pointerCancel);
  window.addEventListener("pointerdown", secondFinger, true);
  window.addEventListener("touchmove", touchMove, { passive: false });
  window.addEventListener("touchend", touchEnd, { passive: false });
  window.addEventListener("mousedown", ignoreDragMouse, true);
  window.addEventListener("blur", windowBlur);
  window.addEventListener("keydown", escape);
  window.addEventListener("pointerdown", resetClick, true);
  window.addEventListener("click", ignoreDragClick, true);
  // The rows changed under a held pointer: its targets are no longer right.
  createEffect(on(() => keys().join("\n"), () => { if (press) finishDrag(false); }, { defer: true }));
  onCleanup(() => {
    clearDrag();
    window.removeEventListener("pointermove", pointerMove);
    window.removeEventListener("pointerup", pointerUp);
    window.removeEventListener("pointercancel", pointerCancel);
    window.removeEventListener("pointerdown", secondFinger, true);
    window.removeEventListener("touchmove", touchMove);
    window.removeEventListener("touchend", touchEnd);
    window.removeEventListener("mousedown", ignoreDragMouse, true);
    window.removeEventListener("blur", windowBlur);
    window.removeEventListener("keydown", escape);
    window.removeEventListener("pointerdown", resetClick, true);
    window.removeEventListener("click", ignoreDragClick, true);
  });

  function togglePin(key: string) {
    const name = nameOf(key);
    const was = pinned().has(key);
    const home = holder().get(key);
    save((current) => was ? unpin(current, key) : pin(current, key),
      was ? `${name} unpinned.` : `${name} pinned to the top.`,
      `Couldn't save the pin. ${name} went back to its place.`, key);
    if (was && home && !rowFor(key)) focusRow(groupKey(home.id));
  }

  function moveToGroup(key: string, group?: ArrangementGroup) {
    if (group && !itemOf(key)?.selected) setGroupCollapsed(group.id, false);
    const home = holder().get(key);
    const order = keysOf({ group: group?.id }).filter((other) => other !== key);
    // Out of its group, the item comes next to the group.
    const at = !group && home ? order.indexOf(groupKey(home.id)) + 1 : 0;
    order.splice(at || order.length, 0, key);
    place(key, { group: group?.id }, order, `${nameOf(key)} moved ${group ? `to ${group.name}` : "back to the list"}.`);
  }

  function finishRename(value: string | undefined, focus: boolean) {
    const edit = editing();
    if (!edit) return;
    const original = groups().get(edit.id);
    const name = value?.trim().slice(0, 40) || original?.name;
    setEditing(undefined);
    const fresh = edit.fresh;
    if (original && name && fresh && (value !== undefined || fresh.member !== undefined)) {
      save((current) => addGroup(current, { id: edit.id, name }, fresh.member), `${name} created.`,
        `Couldn't save the new group ${name}.`);
    } else if (original && name && !fresh && original.name !== name) {
      save((current) => renameGroup(current, edit.id, name), `${original.name} renamed to ${name}.`,
        `Couldn't rename ${original.name}. It has its old name again.`);
    }
    if (focus) focusRow(groupKey(edit.id));
  }

  function ungroupGroup(group: ArrangementGroup) {
    setGroupCollapsed(group.id, false);
    const first = shownMembers(group.id)[0];
    // The open page goes away with its group: it gives its place in the history to the first item.
    if (pageOpen(group.id)) {
      const member = membersOf(group.id)[0];
      navigate(member ? itemOf(member)!.href : "/", { replace: true });
    }
    save((current) => ungroup(current, group.id), `${group.name} ungrouped. Its items moved back to the list.`,
      `Couldn't ungroup ${group.name}.`);
    if (first) focusRow(first);
  }

  const action = (label: string, icon: IconName | undefined, run: () => void, options?: { disabled?: boolean; danger?: boolean }) => (
    <button type="button" class="session-action" classList={{ "durable-agent-delete-action": options?.danger }}
      disabled={options?.disabled} onClick={run}>
      <Show when={icon} fallback={<span class="session-action-no-icon" aria-hidden="true" />}>
        {(name) => <Icon name={name()} aria-hidden="true" />}
      </Show>{label}
    </button>
  );
  const separator = () => <hr class="session-menu-separator" />;

  const pinAction = (key: string) => (
    <Show when={pinned().has(key)} fallback={action("Pin", "pin", () => togglePin(key), { disabled: !ready() })}>
      {action("Unpin", "pin-off", () => togglePin(key), { disabled: !ready() })}
    </Show>
  );
  function stepKey(key: string, by: -1 | 1) {
    if (!ready()) return;
    const target = step(view(), key, by, collapsedGroups());
    if (target) place(key, target.to, target.order);
  }
  function onStep(event: KeyboardEvent, key: string) {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    stepKey(key, event.key === "ArrowUp" ? -1 : 1);
  }

  /** A right click opens the menu of an item at the pointer. */
  function contextMenu(event: MouseEvent & { currentTarget: HTMLElement }, open: OpenMenu | undefined) {
    const target = event.target as Element;
    // The menu is elsewhere in the page, and a name field has the menu of the browser.
    if (!event.currentTarget.contains(target) || target.closest("input, .durable-agent-confirm, .durable-agent-delete-error")) return;
    event.preventDefault();
    // Android also sends this event during a long press.
    if (press?.touch) return;
    const item = event.currentTarget.querySelector<HTMLElement>(itemControl);
    if (item) open?.(item, { x: event.clientX, y: event.clientY });
  }
  function onItemKey(event: KeyboardEvent & { currentTarget: HTMLElement }, key: string, open: OpenMenu | undefined) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      open?.(event.currentTarget);
      return;
    }
    onStep(event, key);
  }

  function moveActions(key: string) {
    const up = () => step(view(), key, -1, collapsedGroups());
    const down = () => step(view(), key, 1, collapsedGroups());
    const go = (target: ReturnType<typeof up>) => { if (target) place(key, target.to, target.order); };
    return (<>
      <button type="button" class="session-action" disabled={!ready() || !up()} onClick={() => go(up())}>
        <Icon name="arrow-up" aria-hidden="true" />Move up
      </button>
      <button type="button" class="session-action" disabled={!ready() || !down()} onClick={() => go(down())}>
        <Icon name="arrow-down" aria-hidden="true" />Move down
      </button>
    </>);
  }

  function ItemMenu(menu: { item: SidebarItem }) {
    const key = menu.item.key;
    const [choosing, setChoosing] = createSignal(false);
    const current = () => pinned().has(key) ? undefined : holder().get(key);
    return (
      <Show when={choosing()} fallback={<>
        <Show when={menu.item.first}>{(first) => <>{action(first().label, first().icon, first().run)}{separator()}</>}</Show>
        {pinAction(key)}
        <button type="button" class="session-action" disabled={!ready()} onClick={(event) => {
          event.stopPropagation();
          const panel = event.currentTarget.parentElement!;
          setChoosing(true);
          queueMicrotask(() => panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus());
        }}>
          <Icon name="folder-input" aria-hidden="true" />Move to group
        </button>
        {separator()}
        {moveActions(key)}
        <Show when={menu.item.rename || menu.item.actions?.length}>
          {separator()}
          <Show when={menu.item.rename}>{action("Rename", "pen", () => { props.dismissMenu(); setRenamingItem(key); })}</Show>
          <For each={menu.item.actions}>{(entry) => <>
            {action(entry.label, entry.icon, entry.run, entry)}
            <Show when={entry.note}>{(note) => <p class="durable-agent-delete-note">{note()}</p>}</Show>
          </>}</For>
        </Show>
      </>}>
        <div class="durable-group-menu-label">Move to</div>
        <For each={[...groups().values()].filter((group) => group.id !== current()?.id)}>
          {(group) => action(group.name, "folder", () => moveToGroup(key, group))}
        </For>
        <Show when={current()}>{action("Out of the group", "corner-left-up", () => moveToGroup(key))}</Show>
        {separator()}
        {action("New group", "plus", () => newGroup(key))}
      </Show>
    );
  }

  function GroupMenu(menu: { group: ArrangementGroup }) {
    const key = groupKey(menu.group.id);
    return (<>
      {pinAction(key)}
      {moveActions(key)}
      {separator()}
      {action("Rename", "pen", () => { props.dismissMenu(); setEditing({ id: menu.group.id }); }, { disabled: !ready() })}
      {separator()}
      {action("Ungroup", "ungroup", () => ungroupGroup(menu.group), { disabled: !ready() })}
    </>);
  }

  const groupField = (group: ArrangementGroup) => (
    <input class="durable-group-rename" aria-label="Group name" maxLength={40} value={group.name}
      ref={(input) => queueMicrotask(() => { input.focus(); input.select(); })}
      onBlur={(event) => { if (editing()?.id === group.id) finishRename(event.currentTarget.value, false); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" && event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        finishRename(event.key === "Enter" ? event.currentTarget.value : undefined, true);
      }} />
  );

  const smallFace = (item: SidebarItem) => {
    const face = item.big?.face ?? item.face;
    if (face === "hash") return <span class="durable-small-face">#</span>;
    if ("icon" in face) return <span class="durable-small-face"><Icon name={face.icon} aria-hidden="true" /></span>;
    return <span class="durable-small-face session-avatar">{face.avatar()}</span>;
  };

  const spinner = () => (
    <span class="durable-agent-energy" aria-hidden="true">
      <canvas ref={(canvas) => onCleanup(registerNova(canvas, root))} />
    </span>
  );

  function renderFace(item: SidebarItem, tile = false) {
    const face = () => (tile ? item.big?.face : undefined) ?? item.face;
    const badge = () => tile && !item.working && item.big
      ? <span class="durable-thread-badge" aria-hidden="true"><Icon name={item.big.badge} aria-hidden="true" /></span>
      : undefined;
    const title = () => item.gateway ? `Runs on ${item.gateway} (linked gateway)` : undefined;
    const avatar = () => { const value = face(); return typeof value === "object" && "avatar" in value ? value : undefined; };
    const icon = () => { const value = face(); return typeof value === "object" && "icon" in value ? value.icon : undefined; };
    return (
      <Show when={avatar()} fallback={
        <span class="durable-room-hash" title={title()}>
          <Show when={icon()} fallback="#">{(name) => <Icon name={name()} aria-hidden="true" />}</Show>
          {badge()}
          <Show when={item.working}>{spinner()}</Show>
        </span>
      }>{(value) =>
        <span class="durable-agent-avatar" title={title()}>
          <span class="session-avatar">{value().avatar()}</span>
          {badge()}
          <Show when={item.working}>{spinner()}</Show>
        </span>
      }</Show>
    );
  }

  /**
   * Only the item says if it is selected. `A` of the router marks each link to the open path, whatever its
   * query, and a thread has the path of its agent or room. This effect runs after the one of `A`.
   * A row that comes while a page change waits for its data does not hear of it, so the end of the wait
   * runs this again. A new thread has such a row.
   */
  function markSelected(link: HTMLAnchorElement, item: SidebarItem) {
    createEffect(() => {
      void location.pathname;
      void location.search;
      void routing();
      link.classList.toggle("active", item.selected);
      if (item.selected) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function renderItem(key: string, tile = false) {
    const item = itemOf(key)!;
    const twoLines = !!item.line;
    const gatewayTitle = () => item.gateway ? `Runs on ${item.gateway} (linked gateway)` : undefined;
    let openMenu: OpenMenu | undefined;
    const name = () => <span class="durable-agent-name" title={gatewayTitle()}>{item.name}</span>;
    return (
      <div class={"session-row-wrap " + (twoLines ? "durable-agent-row" : "durable-room-row")} data-key={key}
        role={tile ? undefined : "listitem"}
        classList={{
          "durable-pinned-tile": tile, unread: item.unread, closing: item.phase === "closing",
          released: item.phase === "released", "confirming-delete": !!item.replacement,
        }}
        onPointerEnter={() => item.onIntent?.(false)}
        onPointerLeave={() => item.onIntentEnd?.()}
        onPointerDown={(event) => {
          if (item.replacement || (event.target as Element).closest(".session-actions")) return;
          item.onIntent?.(true);
          pointerDown(event, key, event.currentTarget, openMenu);
        }}
        onContextMenu={(event) => contextMenu(event, openMenu)}>
        <Show when={tile || !item.replacement} fallback={untrack(() => item.replacement!())}>
          <Show when={renamingItem() !== key} fallback={untrack(() => renameField(item, twoLines))}>
          <A href={item.href} draggable={false} activeClass="route-active" ref={(link: HTMLAnchorElement) => markSelected(link, item)}
            class={"session-row " + (twoLines ? "durable-agent-link" : "durable-room-link")}
            classList={{ active: item.selected }}
            title={tile ? [item.tooltip ?? item.name, gatewayTitle()].filter(Boolean).join(" · ") : twoLines ? item.name : item.tooltip}
            onFocus={() => item.onIntent?.(true)}
            onClick={(event) => item.onClick?.(event)}
            onKeyDown={(event) => onItemKey(event, key, openMenu)}
          >
            {renderFace(item, tile)}
            <span class="durable-agent-copy">
              <span class="durable-agent-line">
                {name()}
                <Show when={!tile && item.gateway}>{(host) =>
                  <span class="remote-agent-mark durable-agent-gateway" aria-hidden="true" title={gatewayTitle()}>@{host()}</span>
                }</Show>
              </span>
              <Show when={item.gateway}>{(host) => <span class="durable-agent-sr-only">, on {host()}</span>}</Show>
              <Show when={twoLines}>
                <span class="durable-agent-description" aria-hidden={item.phase === "closing" || undefined}>{item.line!()}</span>
              </Show>
            </span>
            <Show when={item.status}>{(status) => <span class="durable-agent-sr-only">{status()}</span>}</Show>
            <span class="durable-agent-meta">
              <Show when={!item.unread && item.time}>{(time) =>
                <time class="durable-agent-time" dateTime={new Date(time().at).toISOString()}>{time().label}</time>
              }</Show>
              <Show when={item.unread}>
                <Show when={twoLines} fallback={<span class="durable-agent-dot durable-room-unread" role="img" aria-label={item.needsYou ? "Needs you" : "Unread"} />}>
                  <span class="durable-agent-dot" aria-hidden="true" />
                </Show>
              </Show>
            </span>
          </A>
          </Show>
          <props.Menu list label={`${item.name} menu`} noTrigger={tile} openWith={(open) => { openMenu = open; }}>
            <ItemMenu item={item} />
          </props.Menu>
        </Show>
        <Show when={!tile && !!item.footnote}>{untrack(() => item.footnote!())}</Show>
      </div>
    );
  }

  function renameField(item: SidebarItem, twoLines: boolean) {
    const original = item.name;
    const finish = (input: HTMLInputElement, keep: boolean, refocus: boolean) => {
      if (renamingItem() !== item.key) return;
      const name = input.value.trim();
      setRenamingItem(undefined);
      if (refocus) queueMicrotask(() => focusRow(item.key));
      if (keep && name && name !== original) item.rename?.(name);
    };
    return (
      <div class={"session-row " + (twoLines ? "durable-agent-link" : "durable-room-link")} classList={{ active: item.selected }}>
        {renderFace(item)}
        <span class="durable-room-line">
          <input class="durable-group-rename" type="text" aria-label={item.renameLabel ?? "Room name"} maxLength={item.nameLimit ?? 200}
            autocomplete="off" spellcheck={false} value={original}
            ref={(input) => queueMicrotask(() => { input.focus(); input.select(); })}
            onKeyDown={(event) => {
              if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
              event.preventDefault();
              event.stopPropagation();
              finish(event.currentTarget, event.key === "Enter", true);
            }}
            onBlur={(event) => finish(event.currentTarget, true, false)} />
        </span>
      </div>
    );
  }

  function state(group: () => ArrangementGroup) {
    const members = () => membersOf(group().id);
    return {
      members,
      // A run that ends does not light its group: the spinner of the row only fades out.
      working: () => members().some((key) => { const item = itemOf(key); return item?.working && item.phase !== "closing"; }),
      news: () => members().filter((key) => { const item = itemOf(key); return !item?.needsYou && (item?.news ?? item?.unread); }).length,
      needs: () => members().filter((key) => itemOf(key)?.needsYou).length,
    };
  }

  /** What a screen reader hears about the items of a group. A question is counted apart from the new messages. */
  const groupSaid = ({ working, news, needs }: ReturnType<typeof state>) => (working() ? ", something is working" : "")
    + (needs() ? `, ${needs()} ${needs() === 1 ? "needs" : "need"} you` : "")
    + (news() ? `, ${news()} with new messages` : "");

  function renderGroup(id: string) {
    const group = createMemo((previous: ArrangementGroup) => groups().get(id) ?? previous, groups().get(id)!);
    const counts = state(group);
    const { members, working, news, needs } = counts;
    const rows = () => shownMembers(id);
    const collapsed = () => collapsedGroups().has(id);
    const bodyId = createUniqueId();
    let openMenu: OpenMenu | undefined;
    const chevron = () => <Icon name="chevron-down" size={14} class="durable-group-chevron" aria-hidden="true" />;
    return (
      <section class="durable-agent-group" data-group={id} aria-label={group().name} classList={{ collapsed: collapsed() }}>
        <div class="durable-group-header" data-key={groupKey(id)} classList={{ "durable-drop-into": drop()?.into === id }}
          onPointerDown={(event) => pointerDown(event, groupKey(id), event.currentTarget, openMenu)}
          onContextMenu={(event) => contextMenu(event, openMenu)}>
          <Show when={editing()?.id !== id} fallback={<div class="durable-group-heading">{chevron()}{groupField(group())}</div>}>
          <div class="durable-group-heading" classList={{ open: pageOpen(id) }}>
            <button type="button" class="durable-group-arrow" aria-label={`Show items of ${group().name}`}
              aria-expanded={!collapsed()} aria-controls={bodyId}
              onClick={() => setGroupCollapsed(id, !collapsed())}>
              {chevron()}
            </button>
            <A class="durable-group-link" href={groupHref(id)} draggable={false} data-group-heading={id} data-group-drop={id}
              aria-current={pageOpen(id) ? "page" : undefined}
              onDblClick={() => setEditing({ id })}
              onKeyDown={(event) => onItemKey(event, groupKey(id), openMenu)}>
              <span class="durable-group-name">{group().name}</span>
              <Show when={collapsed()}>
                <span class="durable-group-status" aria-hidden="true">
                  {/* A worker can run for a long time, so a question takes the place of the spinner. */}
                  <Show when={working() && !needs()} fallback={
                    <Show when={news() || needs()} fallback={<span class="durable-group-count">{members().length}</span>}>
                      <span class="durable-agent-dot" />
                    </Show>
                  }>{spinner()}</Show>
                </span>
                <span class="durable-agent-sr-only">{groupSaid(counts)}</span>
              </Show>
            </A>
          </div>
          <props.Menu list label={`${group().name} group menu`} openWith={(open) => { openMenu = open; }}>
            <GroupMenu group={group()} />
          </props.Menu>
          </Show>
        </div>
        <div id={bodyId} class="durable-group-body">
          <For each={collapsed() ? rows().filter((key) => itemOf(key)?.selected) : rows()}>
            {(key) => renderItem(key)}
          </For>
          <Show when={!collapsed() && rows().length === 0}>
            <div class="durable-group-empty" data-group-drop={id}>
              {members().length ? `${members().length} pinned above` : heldBack(group().items) ?? "Drag anything here"}
            </div>
          </Show>
        </div>
      </section>
    );
  }

  function renderGroupTile(id: string) {
    const group = createMemo((previous: ArrangementGroup) => groups().get(id) ?? previous, groups().get(id)!);
    const counts = state(group);
    const { members, working, news, needs } = counts;
    let openMenu: OpenMenu | undefined;
    return (
      <div class="session-row-wrap durable-pinned-tile durable-group-tile" data-key={groupKey(id)}
        onPointerDown={(event) => pointerDown(event, groupKey(id), event.currentTarget, openMenu)}
        onContextMenu={(event) => contextMenu(event, openMenu)}>
        <Show when={editing()?.id !== id} fallback={<div class="session-row">{groupField(group())}</div>}>
          <A href={groupHref(id)} draggable={false} class="session-row" classList={{ active: pageOpen(id) }}
            aria-current={pageOpen(id) ? "page" : undefined}
            onKeyDown={(event) => onItemKey(event, groupKey(id), openMenu)}>
            <span class="durable-group-avatar">
              <span class="durable-group-mosaic">
                <For each={members().slice(0, 4)}>{(member) => smallFace(itemOf(member)!)}</For>
              </span>
              <Show when={working()}>{spinner()}</Show>
            </span>
            <span class="durable-agent-name">{group().name}</span>
            <Show when={news() || needs()}><span class="durable-agent-meta"><span class="durable-agent-dot" aria-hidden="true" /></span></Show>
            <span class="durable-agent-sr-only">{groupSaid(counts)}</span>
          </A>
        </Show>
        <props.Menu list noTrigger label={`${group().name} group menu`} openWith={(open) => { openMenu = open; }}>
          <GroupMenu group={group()} />
        </props.Menu>
      </div>
    );
  }

  const entries = createMemo(() => [
    ...sources.flatMap((source) => source.entries?.() ?? []),
    { label: "New group", icon: "folder", order: 100, run: () => newGroup() } satisfies SidebarEntry,
  ].sort((a, b) => a.order - b.order));

  return (
    <section ref={root} class="sidebar-sessions durable-agent-list" aria-label={props.label}>
      <span class="durable-agent-sr-only" id={hintId}>Drag a row, or press Option and the up or down arrow, to reorder.</span>
      <span class="durable-agent-sr-only" role="status" aria-live="polite">{announcement()}</span>
      <Show when={dragging() && pins().length === 0}>
        <div class="durable-pin-zone" classList={{ "durable-drop-into": drop()?.to === "pinned" }} ref={pinZone}>
          Drop here to pin
        </div>
      </Show>
      <Show when={pins().length > 0}>
        <section class="durable-pinned-shelf" aria-label="Pinned" ref={pinShelf}>
          <For each={pins()}>{(key, index) => <>
            {untrack(() => isGroup(key) ? renderGroupTile(groupId(key)) : renderItem(key, true))}
            {/* What takes the place of a tile, or follows it, comes under its row of four. */}
            <Show when={index() % 4 === 3 || index() === pins().length - 1}>
              <For each={pins().slice(index() - index() % 4, index() + 1).filter((pinnedKey) => !isGroup(pinnedKey))}>{(pinnedKey) => {
                const item = () => itemOf(pinnedKey);
                return <Show when={!!item()?.replacement} fallback={<Show when={!!item()?.footnote}>{untrack(() => item()!.footnote!())}</Show>}>
                  {untrack(() => item()!.replacement!())}
                </Show>;
              }}</For>
            </Show>
          </>}</For>
        </section>
      </Show>
      <div class="durable-new-row">
        <props.Menu list label="New" trigger={<><span class="durable-new-icon"><Icon name="plus" aria-hidden="true" /></span>New</>}>
          <EntryMenu entries={entries()} disabled={(entry) => entry.label === "New group" && !ready()} />
        </props.Menu>
      </div>
      <div class="sessions-list" classList={{ "is-dragging": dragging() }} role="list" aria-describedby={hintId} aria-busy={pendingSaves() > 0 || !ready()} ref={list}
        onScroll={() => putCached(scrollKey, list.scrollTop)}>
        <Show when={saveError() || error()}>{(message) =>
          <div role="alert" class="durable-agent-error">{message()}</div>
        }</Show>
        <For each={sources}>{(source) => <>{source.notice?.()}</>}</For>
        <For each={topKeys()}>{(key) => isGroup(key) ? renderGroup(groupId(key)) : renderItem(key)}</For>
      </div>
      <Show when={drop()?.line}>{(line) => (
        <span class="durable-agent-drop-line" aria-hidden="true"
          style={{ left: `${line().x}px`, top: `${line().y}px`, width: `${line().width}px`, height: `${line().height}px` }} />
      )}</Show>
      <For each={sources}>{(source) => <>{source.overlay?.()}</>}</For>
    </section>
  );
}
