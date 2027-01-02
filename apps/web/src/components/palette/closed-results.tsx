/* The closed threads and archived items of the chat search, as results of the palette. */
import { createMemo } from "solid-js";
import type { ClosedChat } from "@mage/shared/types";
import { rawAgentId } from "../../api/gateway";
import { roomHref } from "../../api/rooms";
import { rememberArchivedItem } from "../../lib/extension-items";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { iconName } from "../ui/Icon";
import type { PaletteResult, ResultSource } from "./results";

/** A closed chat, with the linked gateway that answered it. */
export type ClosedRow = ClosedChat & { gateway?: string };

const threadQuery = (threadId: string) => `?thread=${encodeURIComponent(threadId)}`;

function toResult(chat: ClosedRow, onSelect: () => void): PaletteResult {
  const item = chat.kind === "chat" ? chat.item : undefined;
  return {
    key: JSON.stringify(["closed", chat.gateway, chat.kind === "chat" ? chat.agentId : chat.roomId, chat.threadId]),
    name: chat.title,
    face: item ? { icon: iconName(item.type.icon) }
      : chat.kind === "room" ? "hash"
      : { avatar: () => <AgentAvatarFill avatar={chat.avatar} agentId={chat.agentId} draggable={false} /> },
    large: false,
    what: item ? `Archived ${item.type.name.toLowerCase()}`
      : chat.kind === "room" ? `Closed thread in #${chat.roomName}` : `Closed thread with ${chat.agentName}`,
    gateway: chat.gateway,
    unread: false,
    needsYou: false,
    at: chat.lastMessageAt,
    first: false,
    closed: true,
    open: false,
    // A room page leaves a closed thread, unless the address names a message of it.
    href: chat.kind === "chat" ? `/chat/${encodeURIComponent(chat.agentId)}${threadQuery(chat.threadId)}`
      : `${roomHref({ id: rawAgentId(chat.roomId, chat.gateway), gateway: chat.gateway })}${threadQuery(chat.threadId)}#m=${encodeURIComponent(chat.messageId)}`,
    title: chat.gateway ? `Runs on ${chat.gateway} (linked gateway)` : undefined,
    onClick: () => {
      if (chat.kind === "chat" && chat.item) rememberArchivedItem(chat, chat.item);
      onSelect();
    },
  };
}

/** The page and thread of a row, also with a message in its address. */
const chatAddress = (href: string) => href.split("#", 1)[0];

/** `shown` are the rows of the sidebar. A chat that is open or active there has that row only. */
export function closedResults(chats: () => ClosedRow[], shown: () => PaletteResult[], onSelect: () => void): ResultSource {
  // One result for each chat of an answer, so that its row stays.
  const results = createMemo(() => chats().map((chat) => toResult(chat, onSelect)));
  return {
    results: () => {
      const taken = new Set(shown().map((result) => chatAddress(result.href)));
      return results().filter((result) => !taken.has(chatAddress(result.href)));
    },
    typedOnly: true,
  };
}
