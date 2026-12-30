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

export function addGroup(current: Arrangement, group: { id: string; name: string }, member?: string): Arrangement {
  return {
    items: [...withPlaces(current.items, [member]), groupKey(group.id)],
    pinned: current.pinned,
    groups: [...(member ? leaveGroups(current.groups, member) : current.groups),
      { id: group.id, name: group.name, items: member ? [member] : [] }],
  };
}

export function moveGroup(current: Arrangement, id: string, step: number): Arrangement {
  const keys = orderedGroups(current).map((group) => groupKey(group.id));
  const from = keys.indexOf(groupKey(id));
  const to = from + step;
  if (from < 0 || to < 0 || to >= keys.length) return current;
  keys.splice(from, 1);
  keys.splice(to, 0, groupKey(id));
  return { ...current, items: replaceSlots(withPlaces(current.items, keys), keys) };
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

export function renameGroup(current: Arrangement, id: string, name: string): Arrangement {
  return { ...current, groups: current.groups.map((group) => group.id === id ? { ...group, name } : group) };
}

export function ungroup(current: Arrangement, id: string): Arrangement {
  return {
    ...current,
    items: without(current.items, groupKey(id)),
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
