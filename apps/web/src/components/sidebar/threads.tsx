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
import type { SidebarItem, SidebarSourceFactory } from "./items";

const prefix = "thread/";

/** The key of docs/api.md: raw IDs, and an empty gateway for this one. */
function threadKey(thread: OpenThread) {
  const owner = thread.agentId !== undefined ? "agent" : "room";
  const ownerId = rawAgentId(thread.agentId ?? thread.roomId!, thread.gateway);
  return prefix + [thread.gateway ?? "", owner, ownerId, thread.id].map(encodeURIComponent).join("/");
}

type Owner = { agent: Agent; room?: undefined } | { room: SidebarRoom; agent?: undefined };

/**
 * The open threads of the last answers, for each account. Its store is the key: a source can leave the page
 * with the phone sidebar, and the next one must know which threads closed since then.
 */
const seenThreads = new WeakMap<object, Map<string, OpenThread>>();

export function threadSource(props: {
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  onSelect?: () => void;
}): SidebarSourceFactory {
  return (host) => {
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
      .filter((thread) => threadsInSidebar(thread.gateway) && ownerOf(thread))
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
      const avatar = () => <AgentAvatarFill avatar={holder().agent?.avatar} agentId={agentId!} draggable={false} />;
      return {
        key,
        face: agentId !== undefined ? { avatar } : { icon: "message-square" },
        big: { face: agentId !== undefined ? { avatar } : "hash", badge: "message-square" },
        get name() { return thread().title; },
        get about() { return about(); },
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
        onClick: () => props.onSelect?.(),
        onIntent: (now) => { if (now && agentId !== undefined && !selected()) prefetchChat(agentId, id); },
      };
    }

    return {
      keys: () => [...listed().keys()],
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
