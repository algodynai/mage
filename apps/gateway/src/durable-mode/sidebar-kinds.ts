import type { AgentConfig } from "@mage/shared";
import type { Context } from "hono";
import { getAgent } from "../config/index.js";
import type { DurableWeb } from "../durable/web.js";
import { logError } from "../logging.js";
import { addGatewaySuffix, isSupportedRemoteAgentId } from "../relay/agent-id.js";
import { mayUseLinks } from "../relay/link-trust.js";
import { fetchRemoteJson } from "../relay/remote.js";
import { getLinkedGateways } from "../relay/state.js";
import { canUseRooms } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { linkedThread } from "./agent-activity.js";
import type { SidebarKind } from "./sidebar-arrangement-routes.js";
import { durableAgentEligible, durableModeEnabledFor } from "./resolve.js";
import { roomPinPrefix } from "./sidebar-room-key.js";

type Deps = {
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  getVisibleAgents(c: Context): Promise<AgentConfig[]>;
};

/** Thread and extension keys encode each part. The local gateway is an empty part. */
const key = (...parts: string[]) => parts.map(encodeURIComponent).join("/");

/** One read can list more than once. It asks the linked gateways only one time, to wait one time limit. */
const linkedAnswers = new WeakMap<Context, Map<string, Promise<{ gateway: string; body: unknown }[]>>>();

/** Asks the linked gateways at the same time. One that gives no answer adds nothing. */
async function fromLinks<T>(c: Context, deps: Deps, path: string, read: (body: unknown, gateway: string) => T[]): Promise<T[]> {
  // Local multi-user mode keeps the relay off, so no account can open a linked item.
  if (deps.isMultiUser() || !mayUseLinks(c)) return [];
  const asked = linkedAnswers.get(c) ?? new Map<string, Promise<{ gateway: string; body: unknown }[]>>();
  linkedAnswers.set(c, asked);
  const answers = asked.get(path) ?? Promise.all(getLinkedGateways().map(async (gateway) =>
    ({ gateway: gateway.name, body: await fetchRemoteJson<unknown>(gateway, path) })));
  asked.set(path, answers);
  return (await answers).flatMap(({ gateway, body }) => read(body, gateway));
}

/** The local rooms that this person can list. */
async function localRooms(c: Context, deps: Deps) {
  const userId = await deps.getUserId(c);
  const rooms = (c.env as { rooms?: RoomStore } | undefined)?.rooms;
  if (!rooms || !canUseRooms(userId, deps.isMultiUser())) return { rooms, items: [] };
  return { rooms, items: await rooms.list(userId ?? "local") };
}

function agentKind(deps: Deps): SidebarKind {
  return {
    kind: "agent",
    async list(c) {
      const local = (await deps.getVisibleAgents(c)).map(({ id }) => id);
      const linked = await fromLinks(c, deps, "/api/agents", (body, gateway) => (Array.isArray(body) ? body : [])
        .flatMap((agent: { id?: unknown }) => typeof agent?.id === "string" && isSupportedRemoteAgentId(agent.id)
          ? [addGatewaySuffix(agent.id, gateway)] : [])
        // A local agent with the same ID wins, also one that this person cannot see.
        .filter((id) => !getAgent(id)));
      return { items: [...local, ...linked].map((id) => ({ key: "agent/" + id })) };
    },
  };
}

function roomKind(deps: Deps): SidebarKind {
  const item = (gateway: string, id: string, pinned: boolean) =>
    ({ key: roomPinPrefix + encodeURIComponent(gateway) + "/" + id, pinned });
  return {
    kind: "room",
    async list(c) {
      const local = (await localRooms(c, deps)).items.map((room) => item("", room.id, room.pinned));
      const linked = await fromLinks(c, deps, "/api/rooms", (body, gateway) =>
        ((body as { items?: { id?: unknown; pinned?: unknown }[] } | null)?.items ?? [])
          .flatMap((room) => typeof room?.id === "string" ? [item(gateway, room.id, room.pinned === true)] : []));
      return { items: [...local, ...linked] };
    },
  };
}

type LinkedActivity = { agents?: object; threads?: unknown } | null;

/**
 * The open threads of linked gateways. `read` has a prefix only where a gateway says which threads exist: it sent a
 * thread list, and it listed the agent or the room. `listed` has every thread that it named, also one not shown here.
 */
async function linkedThreads(c: Context, deps: Deps) {
  const [answers, rooms] = await Promise.all([
    fromLinks(c, deps, "/api/me/agent-activity?local=1", (body, gateway) => [{ gateway, body: body as LinkedActivity }]),
    fromLinks(c, deps, "/api/rooms", (body, gateway) => {
      const items = (body as { items?: unknown } | null)?.items;
      return (Array.isArray(items) ? items : []).flatMap((room: { id?: unknown }) =>
        typeof room?.id === "string" ? [{ gateway, id: room.id }] : []);
    }),
  ]);
  const read: string[] = [];
  const listed: string[] = [];
  const open: string[] = [];
  for (const { gateway, body } of answers) {
    if (!Array.isArray(body?.threads)) continue;
    read.push(...Object.keys(body.agents ?? {}).map((id) => key("thread", gateway, "agent", id, "")),
      ...rooms.filter((room) => room.gateway === gateway).map((room) => key("thread", gateway, "room", room.id, "")));
    for (const item of body.threads as { id?: unknown; agentId?: unknown; roomId?: unknown }[]) {
      if (typeof item?.id !== "string") continue;
      const [parent, id] = typeof item.roomId === "string" ? ["room", item.roomId] : ["agent", item.agentId];
      if (typeof id !== "string") continue;
      const named = key("thread", gateway, parent!, id, item.id);
      listed.push(named);
      // Shown only with a listed agent or room.
      if (read.includes(key("thread", gateway, parent!, id, "")) && linkedThread(item, gateway).length) open.push(named);
    }
  }
  return { read, listed, open };
}

/** Open private threads and open room threads, of this gateway and of linked gateways. */
function threadKind(deps: Deps): SidebarKind {
  return {
    kind: "thread",
    async list(c, stored) {
      const userId = await deps.getUserId(c);
      if (!await durableModeEnabledFor(userId)) return { items: [] };
      const owner = userId ?? "local";
      // Starts now, so that a read waits for a linked gateway only one time.
      const linked = linkedThreads(c, deps);
      // Each prefix is an agent or a room whose thread list was read.
      const read: string[] = [];
      const open: string[] = [];
      function add(parent: string[], threads: { id: string; closed?: boolean }[]) {
        read.push(key("thread", "", ...parent, ""));
        for (const thread of threads) if (!thread.closed) open.push(key("thread", "", ...parent, thread.id));
      }
      const { durableWeb } = c.env as { durableWeb: DurableWeb };
      const agents = (await deps.getVisibleAgents(c)).filter(durableAgentEligible);
      const lists = await Promise.all(agents.map(async (agent) => {
        try {
          // Never creates a store: an agent without one has no list to read.
          const host = await durableWeb.existingHost(agent);
          return host && { agent, threads: await host.listThreads(owner) };
        } catch (error) {
          logError("Could not list agent threads", error, { agentId: agent.id });
        }
      }));
      for (const list of lists) if (list) add(["agent", list.agent.id], list.threads);
      const { rooms, items } = await localRooms(c, deps);
      for (const room of items) add(["room", room.id], rooms!.threads(room.id));
      const theirs = await linked;
      const listed = new Set([...open, ...theirs.listed]);
      read.push(...theirs.read);
      open.push(...theirs.open);
      return {
        items: open.map((key) => ({ key })),
        gone: stored.filter((key) => !listed.has(key) && read.some((prefix) => key.startsWith(prefix))),
      };
    },
  };
}

/** The kinds of this gateway. New items go to the top in this order. */
export function sidebarKinds(deps: Deps): SidebarKind[] {
  return [threadKind(deps), roomKind(deps), agentKind(deps)];
}
