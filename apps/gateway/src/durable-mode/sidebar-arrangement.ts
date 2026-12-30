import { applyVisibleOrder, replaceSlots } from "./sidebar-ordering.js";
import type { SidebarArrangement, SidebarOrder } from "./sidebar-order-store.js";
import { roomPinPrefix } from "./sidebar-room-key.js";

/*
 * An item key is text whose part before the first `/` names its kind. This module knows the group key,
 * and the two kinds that the agent layout of the old sidebar holds: agents and pinned rooms.
 */
const groupPrefix = "group/";
const agentPrefix = "agent/";
const groupKey = (id: string) => groupPrefix + id;
const agentKey = (id: string) => agentPrefix + id;
const isAgentKey = (key: string) => key.startsWith(agentPrefix);
// The file schema refuses an empty ID, so a bare `agent/` key stays out of the layout.
const agentIds = (keys: readonly string[]) => keys.filter(isAgentKey).map((key) => key.slice(agentPrefix.length)).filter(Boolean);

/** The key of an agent and the keys of its threads. `gateway` is empty for a local agent. */
export function isKeyOfAgent(id: string, { gateway, agentId }: { gateway?: string; agentId: string }): (key: string) => boolean {
  const threads = ["thread", encodeURIComponent(gateway ?? ""), "agent", encodeURIComponent(agentId), ""].join("/");
  return (key) => key === agentKey(id) || key.startsWith(threads);
}

/** Drops duplicates, keys of groups that do not exist, and groups in groups. A key stays in its first group. */
function clean({ items, pinned, groups }: SidebarArrangement): SidebarArrangement {
  const byId = new Map<string, SidebarArrangement["groups"][number]>();
  for (const group of groups) if (!byId.has(group.id)) byId.set(group.id, group);
  const exists = (key: string) => !key.startsWith(groupPrefix) || byId.has(key.slice(groupPrefix.length));
  const members = new Set<string>();
  return {
    items: [...new Set(items.filter(exists))],
    pinned: [...new Set(pinned.filter(exists))],
    groups: [...byId.values()].map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.startsWith(groupPrefix) || members.has(item)) return false;
        members.add(item);
        return true;
      }),
    })),
  };
}

/** A stored arrangement: each group has a place, and `groups` is in the order of those places. */
function normalize(arrangement: SidebarArrangement): SidebarArrangement {
  const { items, pinned, groups } = clean(arrangement);
  const byKey = new Map(groups.map((group) => [groupKey(group.id), group]));
  const places = new Set(items);
  // A group without a place goes to the top, as any new item does.
  const all = [...[...byKey.keys()].filter((key) => !places.has(key)), ...items];
  return { items: all, pinned, groups: all.flatMap((key) => byKey.get(key) ?? []) };
}

export function firstMove(layout: SidebarOrder): SidebarArrangement {
  const groups = layout.groups ?? [];
  const toKey = (id: string) => id.startsWith(roomPinPrefix) ? id : agentKey(id);
  return normalize({
    items: [...layout.agentIds.map(agentKey), ...groups.map(({ id }) => groupKey(id))],
    pinned: (layout.pinned ?? []).map(toKey),
    groups: groups.map(({ id, name, agentIds }) => ({ id, name, items: agentIds.map(agentKey) })),
  });
}

/** The part of an arrangement that the agent layout holds. */
export function agentLayout({ items, pinned, groups }: SidebarArrangement): SidebarOrder {
  return {
    agentIds: agentIds(items),
    pinned: pinned.flatMap((key) => key.startsWith(roomPinPrefix) ? [key] : agentIds([key])),
    groups: groups.map((group) => ({ id: group.id, name: group.name, agentIds: agentIds(group.items) })),
  };
}

/**
 * Gives the owned keys of `items` the order of `order`, in the slots that they have. Owned keys that are
 * not in `order` go away, and a new key goes next to its neighbor in `order`.
 */
function mergeOrder(items: readonly string[], order: readonly string[], owned: (key: string) => boolean): string[] {
  const listed = new Set(order);
  const kept = items.filter((key) => !owned(key) || listed.has(key));
  const known = new Set(kept);
  const result = replaceSlots(kept, order.filter((key) => known.has(key)), owned);
  order.forEach((key, index) => {
    if (known.has(key)) return;
    const next = order.slice(index + 1).find((other) => known.has(other));
    const at = index > 0 ? result.indexOf(order[index - 1]!) + 1 : next === undefined ? result.length : result.indexOf(next);
    result.splice(at, 0, key);
  });
  return result;
}

/** Puts a save of the agent layout back into an arrangement. Items of other kinds keep their slots. */
export function applyAgentLayout(current: SidebarArrangement, layout: SidebarOrder): SidebarArrangement {
  const next = firstMove(layout);
  const groupKeys = next.groups.map((group) => groupKey(group.id));
  const exists = new Set(groupKeys);
  const items = mergeOrder(
    current.items.filter((key) => !key.startsWith(groupPrefix) || exists.has(key)),
    next.items.filter(isAgentKey), isAgentKey,
  );
  const owned = (key: string) => isAgentKey(key) || key.startsWith(roomPinPrefix);
  const prior = new Map(current.groups.map((group) => [group.id, group.items]));
  const moved = new Set(next.groups.flatMap((group) => group.items));
  return normalize({
    items: mergeOrder(items, groupKeys, (key) => key.startsWith(groupPrefix)),
    pinned: replaceSlots(current.pinned, next.pinned, owned),
    groups: next.groups.map((group) => {
      const stored = (prior.get(group.id) ?? []).filter((key) => isAgentKey(key) || !moved.has(key));
      return { ...group, items: replaceSlots(stored, group.items, isAgentKey) };
    }),
  });
}

export type VisibleItem = { key: string; pinned?: boolean };

export function storedKeys({ items, pinned, groups }: SidebarArrangement): string[] {
  return [...new Set([...items, ...pinned, ...groups.flatMap((group) => group.items)])];
}

export function removeKeys(current: SidebarArrangement, gone: (key: string) => boolean): SidebarArrangement {
  if (!storedKeys(current).some(gone)) return current;
  const kept = (keys: string[]) => keys.filter((key) => !gone(key));
  return {
    items: kept(current.items),
    pinned: kept(current.pinned),
    groups: current.groups.map((group) => ({ ...group, items: kept(group.items) })),
  };
}

/**
 * Removes the gone keys and puts each visible item without a place at the top. The pin flag of an item
 * counts only at this first place. Returns `current` when nothing changes.
 */
export function placeItems(current: SidebarArrangement, visible: readonly VisibleItem[], gone: ReadonlySet<string>): SidebarArrangement {
  const kept = removeKeys(current, (key) => gone.has(key));
  const known = new Set(kept.items);
  const added = visible.filter(({ key }) => !known.has(key));
  if (!added.length) return kept;
  const unpinned = new Set(added.filter((item) => item.pinned === false).map(({ key }) => key));
  return normalize({
    ...kept,
    items: [...added.map(({ key }) => key), ...kept.items],
    pinned: [...kept.pinned.filter((key) => !unpinned.has(key)), ...added.filter((item) => item.pinned).map(({ key }) => key)],
  });
}

/** Saves what a person sent. Keys that `next` does not name keep their places, groups and pins. */
export function applySave(current: SidebarArrangement, next: SidebarArrangement): SidebarArrangement {
  const sent = clean(next);
  const groupKeys = sent.groups.map((group) => groupKey(group.id));
  const named = new Set([...groupKeys, ...sent.items, ...sent.pinned, ...sent.groups.flatMap((group) => group.items)]);
  const members = new Map(current.groups.map((group) => [group.id, group.items]));
  // A group that the save leaves out is removed, with its place.
  const groups = new Set(groupKeys);
  const items = applyVisibleOrder(current.items.filter((key) => !key.startsWith(groupPrefix) || groups.has(key)), sent.items);
  const placed = new Set(items);
  return normalize({
    items: [...[...named].filter((key) => !placed.has(key)), ...items],
    pinned: replaceSlots(current.pinned, sent.pinned, (key) => named.has(key)),
    groups: sent.groups.map((group) => ({ ...group, items: replaceSlots(members.get(group.id) ?? [], group.items, (key) => named.has(key)) })),
  });
}

/** Only the visible keys. Every group stays, also with all its items hidden. */
export function visibleArrangement({ items, pinned, groups }: SidebarArrangement, visible: ReadonlySet<string>): SidebarArrangement {
  const shown = (key: string) => key.startsWith(groupPrefix) || visible.has(key);
  return {
    items: items.filter(shown),
    pinned: pinned.filter(shown),
    groups: groups.map((group) => ({ ...group, items: group.items.filter(shown) })),
  };
}
