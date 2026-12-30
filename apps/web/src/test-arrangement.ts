/** Test fixtures for `/api/me/sidebar-arrangement`, written as the agents, pins and groups of a sidebar. */
export type TestLayout = { agentIds: string[]; pinned?: string[]; groups?: { id: string; name: string; agentIds: string[] }[] };
export type TestArrangement = { items: string[]; pinned: string[]; groups: { id: string; name: string; items: string[] }[] };

// An ID with a `/` is already a key, for example of a thread.
const key = (id: string) => id.includes("/") ? id : "agent/" + id;
const id = (value: string) => value.replace(/^agent\//, "");
const agents = (keys: string[]) => keys.filter((value) => !value.startsWith("room/") && !value.startsWith("group/")).map(id);

export function toArrangement({ agentIds, pinned = [], groups = [] }: TestLayout): TestArrangement {
  return {
    items: [...agentIds.map(key), ...pinned.filter((value) => value.startsWith("room/")), ...groups.map((group) => "group/" + group.id)],
    pinned: pinned.map(key),
    groups: groups.map((group) => ({ id: group.id, name: group.name, items: group.agentIds.map(key) })),
  };
}

export function toLayout({ items, pinned, groups }: TestArrangement): Required<TestLayout> {
  return {
    agentIds: agents(items),
    pinned: pinned.map(id),
    groups: [...groups].sort((a, b) => items.indexOf("group/" + a.id) - items.indexOf("group/" + b.id))
      .map((group) => ({ id: group.id, name: group.name, agentIds: agents(group.items) })),
  };
}
