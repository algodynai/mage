/*
 * The sidebar arrangement of docs/api.md, and the changes that a person can make to it.
 * An item is a key. No function here knows the kind of an item, except the group key.
 */
export type ArrangementGroup = { id: string; name: string; items: string[] };
export type Arrangement = { items: string[]; pinned: string[]; groups: ArrangementGroup[] };

export const emptyArrangement: Arrangement = { items: [], pinned: [], groups: [] };

/** Gives the keys of `order` that `keys` has their new order, in the slots that they have. */
function replaceSlots(keys: string[], order: string[]) {
  const known = new Set(keys);
  const next = order.filter((key) => known.has(key));
  const moving = new Set(next);
  let index = 0;
  return keys.map((key) => moving.has(key) ? next[index++]! : key);
}

/** Gives each key a place. A new one goes to the top, where the screen shows it. */
function withPlaces(items: string[], keys: (string | undefined)[]) {
  const known = new Set(items);
  return [...keys.filter((key): key is string => key !== undefined && !known.has(key)), ...items];
}

/**
 * `order` is the section on screen after the move of `moved`. A key without a place gets one only
 * when it moved or when the move put `moved` next to it: a save must not overwrite a place that a
 * slow linked gateway hides.
 */
export function reorder(current: Arrangement, order: string[], moved: string, where?: "pinned" | { group: string }): Arrangement {
  if (where === "pinned") return { ...current, pinned: replaceSlots(current.pinned, order) };
  const at = order.indexOf(moved);
  return {
    ...current,
    items: replaceSlots(withPlaces(current.items, [order[at - 1], moved, order[at + 1]]), order),
    groups: where
      ? current.groups.map((group) => group.id === where.group ? { ...group, items: replaceSlots(group.items, order) } : group)
      : current.groups,
  };
}

export const groupKey = (id: string) => "group/" + id;

/** A key that `answer` leaves out keeps the place, group and pin that it has in `kept`. */
export function keepLeftOut(answer: Arrangement, kept: Arrangement): Arrangement {
  const listed = new Set([...answer.items, ...answer.pinned, ...answer.groups.flatMap((group) => group.items)]);
  // An answer has all groups, so a group key that it does not have is gone.
  const leftOut = (key: string) => !listed.has(key) && !key.startsWith(groupKey(""));
  const keep = (next: string[], before: string[]) => {
    const result = [...next];
    before.forEach((key, index) => {
      if (!leftOut(key)) return;
      const previous = before.slice(0, index).findLast((other) => result.includes(other));
      result.splice(previous === undefined ? 0 : result.indexOf(previous) + 1, 0, key);
    });
    return result;
  };
  return {
    items: keep(answer.items, kept.items),
    pinned: keep(answer.pinned, kept.pinned),
    groups: answer.groups.map((group) => ({
      ...group, items: keep(group.items, kept.groups.find((other) => other.id === group.id)?.items ?? []),
    })),
  };
}

/** The groups in the order of their keys in `items`. A group without a place is first. */
export function orderedGroups({ items, groups }: Arrangement): ArrangementGroup[] {
  const at = (group: ArrangementGroup) => items.indexOf(groupKey(group.id));
  return [...groups].sort((a, b) => at(a) - at(b));
}

const without = (keys: string[], key: string) => keys.filter((other) => other !== key);
const leaveGroups = (groups: ArrangementGroup[], key: string) =>
  groups.map((group) => ({ ...group, items: without(group.items, key) }));

/** A new group is at the top. With a member, it takes the place of the member. */
export function addGroup(current: Arrangement, group: { id: string; name: string }, member?: string): Arrangement {
  const items = withPlaces(current.items, [member]);
  const holder = member === undefined ? undefined : current.groups.find((other) => other.items.includes(member));
  // A group cannot be in a group: a member of a group gives the place of that group.
  const at = holder ? items.indexOf(groupKey(holder.id)) + 1 : member === undefined ? 0 : items.indexOf(member);
  items.splice(Math.max(0, at), 0, groupKey(group.id));
  return {
    items,
    pinned: member ? without(current.pinned, member) : current.pinned,
    groups: [...(member ? leaveGroups(current.groups, member) : current.groups),
      { id: group.id, name: group.name, items: member ? [member] : [] }],
  };
}

/** Where to put a key: before or after another key. */
export type Beside = { key: string; after: boolean };

function insert(keys: string[], key: string, beside?: Beside) {
  const index = beside ? keys.indexOf(beside.key) : -1;
  const at = index < 0 ? keys.length : index + Number(beside?.after);
  return [...keys.slice(0, at), key, ...keys.slice(at)];
}

export function pin(current: Arrangement, key: string, beside?: Beside): Arrangement {
  return { ...current, items: withPlaces(current.items, [key]), pinned: insert(without(current.pinned, key), key, beside) };
}

export function unpin(current: Arrangement, key: string): Arrangement {
  return { ...current, pinned: without(current.pinned, key) };
}

/** Unpins `key` and puts it last in the group, or in no group without `groupId`. Its place stays. */
export function moveToGroup(current: Arrangement, key: string, groupId?: string): Arrangement {
  return {
    items: withPlaces(current.items, [key]),
    pinned: without(current.pinned, key),
    groups: leaveGroups(current.groups, key)
      .map((group) => group.id === groupId ? { ...group, items: [...group.items, key] } : group),
  };
}

/** A list of the sidebar: the pins, the list itself (`{}`) or a group. */
export type List = "pinned" | { group?: string };

/** `order` is the list on screen after the move, with `key` in it. */
export function move(current: Arrangement, key: string, to: List, order: string[]): Arrangement {
  if (to === "pinned") return reorder(current.pinned.includes(key) ? current : pin(current, key), order, key, "pinned");
  return reorder(moveToGroup(current, key, to.group), order, key, to.group === undefined ? undefined : { group: to.group });
}

/** The keys on screen, in each list. */
export type View = { pinned: string[]; top: string[]; groups: Record<string, string[]> };

const swapped = (keys: string[], from: number, to: number) => {
  const next = [...keys];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/** Where one keyboard step takes `key`. Undefined at the end of the pins or of the list. */
export function step(view: View, key: string, by: -1 | 1, closed: Set<string>): { to: List; order: string[] } | undefined {
  const pin = view.pinned.indexOf(key);
  if (pin >= 0) {
    const next = pin + by;
    return next < 0 || next >= view.pinned.length ? undefined : { to: "pinned", order: swapped(view.pinned, pin, next) };
  }
  const group = Object.keys(view.groups).find((id) => view.groups[id]!.includes(key));
  if (group !== undefined) {
    const members = view.groups[group]!;
    const next = members.indexOf(key) + by;
    if (next >= 0 && next < members.length) return { to: { group }, order: swapped(members, next - by, next) };
    const order = [...view.top];
    const at = order.indexOf(groupKey(group));
    // A pinned group has no row in the list: the item goes to the end that it moves to.
    order.splice(at < 0 ? (by < 0 ? 0 : order.length) : at + Number(by > 0), 0, key);
    return { to: {}, order };
  }
  const from = view.top.indexOf(key);
  const neighbour = view.top[from + by];
  if (from < 0 || neighbour === undefined) return undefined;
  const into = !key.startsWith(groupKey("")) && neighbour.startsWith(groupKey("")) ? neighbour.slice(groupKey("").length) : undefined;
  if (into !== undefined && !closed.has(into)) {
    const members = view.groups[into] ?? [];
    return { to: { group: into }, order: by > 0 ? [key, ...members] : [...members, key] };
  }
  return { to: {}, order: swapped(view.top, from, from + by) };
}

export function renameGroup(current: Arrangement, id: string, name: string): Arrangement {
  return { ...current, groups: current.groups.map((group) => group.id === id ? { ...group, name } : group) };
}

/** The items of the group take its place, in their order. */
export function ungroup(current: Arrangement, id: string): Arrangement {
  const members = current.groups.find((group) => group.id === id)?.items ?? [];
  const items = current.items.filter((key) => !members.includes(key));
  const at = items.indexOf(groupKey(id));
  items.splice(Math.max(0, at), Number(at >= 0), ...members);
  return {
    items,
    pinned: without(current.pinned, groupKey(id)),
    groups: current.groups.filter((group) => group.id !== id),
  };
}

export function removeKey(current: Arrangement, key: string): Arrangement {
  return {
    items: without(current.items, key),
    pinned: without(current.pinned, key),
    groups: leaveGroups(current.groups, key),
  };
}

/** Puts `key` first in the group, out of its old group and the pins. Without the group, nothing changes. */
export function toTopOfGroup(current: Arrangement, key: string, groupId: string): Arrangement {
  if (!current.groups.some((group) => group.id === groupId)) return current;
  return {
    items: withPlaces(current.items, [key]),
    pinned: without(current.pinned, key),
    groups: leaveGroups(current.groups, key)
      .map((group) => group.id === groupId ? { ...group, items: [key, ...group.items] } : group),
  };
}

/** Puts `key` where `before` had it: in the list, the pins and its group. Each other key stays. */
export function restoreKey(current: Arrangement, before: Arrangement, key: string): Arrangement {
  const next = removeKey(current, key);
  const only = (kept: string[], here: string[]) => kept.filter((other) => other === key || here.includes(other));
  return keepLeftOut(next, {
    items: only(before.items, next.items),
    pinned: only(before.pinned, next.pinned),
    groups: next.groups.map((group) => ({
      ...group, items: only(before.groups.find((other) => other.id === group.id)?.items ?? [], group.items),
    })),
  });
}
