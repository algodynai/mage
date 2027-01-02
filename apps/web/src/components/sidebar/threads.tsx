/* The open threads as items of the sidebar, with "Show threads as tabs" off. */
import { createEffect, createMemo, getOwner, runWithOwner, untrack } from "solid-js";
import { watchCached } from "../../api/cache";
import { threadsAsItems } from "../../api/durable-mode";
import { rawAgentId } from "../../api/gateway";
import { roomHref } from "../../api/rooms";
import type { Agent } from "../../api/types";
import { openThreads, type OpenThread } from "../../lib/agent-activity";
import { agentsKey } from "../../lib/agent-list";
import { prefetchChat } from "../../lib/chat-prefetch";
import { sidebarRooms, type SidebarRoom } from "../../lib/rooms";
import { sidebarArrangement } from "../../lib/sidebar-arrangement";
import { threadsInSidebar } from "../../lib/thread-items";
import { conversationUnread, roomConversationUnread, type Screen } from "../../lib/unread";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { closeThreadWithUndo, renameThread, seenThreads, threadKey, type ThreadTarget } from "../chat/thread-actions";
import { impersonationStatus } from "../ImpersonationBanner";
import type { SidebarChoice, SidebarItem, SidebarSourceFactory } from "./items";
import { useNewThread } from "./new-thread";

const prefix = "thread/";

type Owner = { agent: Agent; room?: undefined } | { room: SidebarRoom; agent?: undefined };

export function threadSource(props: {
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  onSelect?: () => void;
  /** Act as with "Show threads as tabs" off. */
  tabsOff?: boolean;
}): SidebarSourceFactory {
  return (host) => {
    const newThread = useNewThread(props.onSelect);
    const agents = createMemo(() => new Map((watchCached<Agent[]>(agentsKey) ?? []).map((agent) => [agent.id, agent])));
    const rooms = createMemo(() => new Map(sidebarRooms().map((room) => [JSON.stringify([room.gateway, room.id]), room])));
    /** The agent or room of a thread. A thread shows only while it is in its list. */
    const ownerOf = (thread: OpenThread): Owner | undefined => {
      if (thread.agentId !== undefined) {
        const agent = agents().get(thread.agentId);
        return agent && { agent };
      }
      const room = rooms().get(JSON.stringify([thread.gateway, rawAgentId(thread.roomId!, thread.gateway)]));
      return room && { room };
    };
    const listed = createMemo(() => new Map(openThreads().items
      .filter((thread) => threadsInSidebar(thread.gateway, props.tabsOff) && ownerOf(thread))
      .map((thread) => [threadKey(thread), thread])));

    // A closed thread loses its place, so that it is a new item when it is reopened. This runs with tabs on too.
    const account = sidebarArrangement();
    createEffect(() => {
      const { items: open, stamp, threadGateways } = openThreads();
      untrack(() => {
        // Without an answer of the activity read, no thread is known to be closed.
        if (!stamp) return;
        const seen = seenThreads.get(account) ?? new Map<string, OpenThread>();
        seenThreads.set(account, seen);
        const current = new Map(open.map((thread) => [threadKey(thread), thread]));
        let closed = false;
        for (const [key, thread] of seen) {
          if (current.has(key)) continue;
          const answered = thread.gateway === undefined || threadGateways[thread.gateway] === true;
          if (!answered || !ownerOf(thread)) continue;
          seen.delete(key);
          host.forget(key);
          closed = true;
        }
        for (const [key, thread] of current) seen.set(key, thread);
        // The gateway removes the place with its answer to this read.
        if (closed) host.refresh();
      });
    });

    /** The agents and rooms that take a new thread, in the order of their list. */
    const takers = (group?: string): SidebarChoice[] => impersonationStatus()?.active ? [] : [
      ...(watchCached<Agent[]>(agentsKey) ?? []).filter((agent) => agent.durable && threadsInSidebar(agent.gateway))
        .map((agent) => ({
          label: agent.name, gateway: agent.gateway,
          face: { avatar: () => <AgentAvatarFill avatar={agent.avatar} agentId={agent.id} draggable={false} /> },
          run: () => newThread({ agentId: agent.id, gateway: agent.gateway }, group),
        })),
      ...sidebarRooms().filter((room) => threadsInSidebar(room.gateway)).map((room) => ({
        label: room.name, gateway: room.gateway, face: "hash" as const,
        run: () => newThread({ roomId: room.id, gateway: room.gateway }, group),
      })),
    ];
    // The entry changes only when it comes or goes: a new one would take the focus out of an open menu.
    const offered = createMemo(() => takers().length > 0);

    const owner = getOwner();
    const items = new Map<string, SidebarItem>();

    function threadItem(key: string, first: OpenThread, firstOwner: Owner): SidebarItem {
      // A closed thread keeps its last data until its row is gone.
      const thread = createMemo((last: OpenThread) => listed().get(key) ?? last, first);
      const holder = createMemo((last: Owner) => ownerOf(thread()) ?? last, firstOwner);
      const agentId = first.agentId;
      const id = first.id;
      const room = () => holder().room;
      const ownerName = () => (holder().agent ?? holder().room)!.name;
      const about = () => agentId !== undefined ? `Thread with ${ownerName()}` : `Thread in #${ownerName()}`;
      const preview = () => thread().excerpt ? (thread().ownExcerpt ? "You: " : "") + thread().excerpt : undefined;
      const selected = () => props.screen.thread === id
        && (agentId !== undefined ? props.screen.agentId === agentId : props.screen.roomId === first.roomId);
      const unread = () => !selected() && (agentId !== undefined
        ? conversationUnread(agentId, id) : roomConversationUnread(room()!, id));
      const target = (): ThreadTarget => agentId !== undefined
        ? { id, gateway: first.gateway, agentId, agentName: ownerName() }
        : { id, gateway: first.gateway, roomId: first.roomId! };
      // A member who can only chat cannot rename a room thread, and the gateway refuses an admin who views as another person.
      const renames = () => !impersonationStatus()?.active && room()?.role !== "read";
      async function close() {
        // The focus goes to the next row, or to the one before the last.
        const keys = [...host.root().querySelectorAll<HTMLElement>("[data-key]")].map((row) => row.dataset.key!);
        const at = keys.indexOf(key);
        const neighbour = keys[at + 1] ?? keys[at - 1];
        host.dismissMenu();
        if (await closeThreadWithUndo(target()) && neighbour) host.focus(neighbour);
      }
      const avatar = () => <AgentAvatarFill avatar={holder().agent?.avatar} agentId={agentId!} draggable={false} />;
      return {
        key,
        face: agentId !== undefined ? { avatar } : { icon: "message-square" },
        big: { face: agentId !== undefined ? { avatar } : "hash", badge: "message-square" },
        get name() { return thread().title; },
        get about() { return about(); },
        // Without a message, `lastActivityAt` is the time of the creation.
        get palette() { return { at: thread().excerpt ? thread().lastActivityAt : undefined, owner: ownerName() }; },
        get preview() { return preview() ?? "No messages yet"; },
        get href() {
          const base = agentId !== undefined ? `/chat/${encodeURIComponent(agentId)}` : roomHref(room()!);
          return base + "?" + new URLSearchParams({ thread: id });
        },
        get unread() { return unread(); },
        get working() { return thread().working; },
        get selected() { return selected(); },
        get time() {
          const at = thread().lastActivityAt;
          return { at, label: props.relativeTime(at, props.now) };
        },
        get status() {
          return (agentId !== undefined ? `, thread with ${ownerName()}` : `, thread in ${ownerName()}`)
            + (thread().working ? ", Working" : "");
        },
        get tooltip() { return [about(), thread().gateway, preview()].filter(Boolean).join(" · "); },
        get rename() { return renames() ? (name: string) => void renameThread(target(), name) : undefined; },
        renameLabel: "Thread name",
        nameLimit: 80,
        // The gateway refuses a close while an admin views the app as another person.
        get actions() {
          return impersonationStatus()?.active ? undefined
            : [{ label: "Close thread", icon: "check" as const, run: () => void close() }];
        },
        onClick: () => props.onSelect?.(),
        onIntent: (now) => { if (now && agentId !== undefined && !selected()) prefetchChat(agentId, id); },
      };
    }

    return {
      keys: () => [...listed().keys()],
      entries: (group) => offered() ? [{
        label: "New thread", icon: "message-square-plus", order: 0, title: "New thread with",
        get search() { return takers().length > 6 ? "Find an agent or room" : undefined; },
        get choices() { return takers(group); },
      }] : [],
      heldBack: (key) => key.startsWith(prefix) && !threadsAsItems() ? "Only threads here, shown as tabs" : undefined,
      item: (key) => {
        const known = items.get(key);
        if (known) return known;
        const thread = listed().get(key);
        if (!thread) return;
        // The item outlives the reader that asked for it first.
        const item = runWithOwner(owner, () => threadItem(key, thread, ownerOf(thread)!))!;
        items.set(key, item);
        return item;
      },
    };
  };
}
