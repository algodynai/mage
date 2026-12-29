import { getAgent } from "../config/index.js";
import type { ClosedLoop, OpenLoop } from "../durable-mode/open-loops.js";
import { addGatewaySuffix, isSupportedRemoteAgentId } from "./agent-id.js";
import { suffixAgentIds, suffixAvatarUrl } from "./remote.js";

/** The page of a linked item on this gateway: its chat, its room or its runs pages, with the same query. */
function localHref(href: string, gatewayName: string): string {
  return href.replace(/^\/(chat|agents|rooms)\/([^/?]+)/, (_match, page: string, id: string) => page === "rooms"
    ? `/rooms/${encodeURIComponent(gatewayName)}/${id}`
    : `/${page}/${encodeURIComponent(addGatewaySuffix(decodeURIComponent(id), gatewayName))}`);
}

/**
 * The Open loops list of a linked gateway, with its names as this gateway knows them. An item that names a linked
 * agent with the exact ID of a local agent is left out: its actions would reach the local agent.
 */
export function suffixOpenLoops(body: unknown, gatewayName: string): unknown {
  // An older gateway sends no closed items.
  const list = body as { items: OpenLoop[]; closed?: ClosedLoop[] };
  // A room serves the avatars of its agents, so their URLs go through the relay.
  const relay = `/api/relay/gateways/${encodeURIComponent(gatewayName)}`;
  const suffixed = <Item extends OpenLoop | ClosedLoop>(entries: Item[]) => entries.flatMap((item) => {
    if (!isSupportedRemoteAgentId(item.agent.id)) return [];
    const { room } = item.place;
    const linkedId = addGatewaySuffix(item.agent.id, gatewayName);
    // Only a room has agents of this computer. There, one comes back with its local ID and avatar.
    const { agentId, avatar } = room
      ? suffixAgentIds({ agentId: item.agent.id, avatar: item.agent.avatar }, gatewayName) as { agentId: string; avatar?: string }
      : { agentId: linkedId, avatar: item.agent.avatar && suffixAvatarUrl(item.agent.avatar, gatewayName) };
    if (getAgent(linkedId)) return [];
    return [{
      ...item,
      gateway: gatewayName,
      id: addGatewaySuffix(item.id, gatewayName),
      agent: { id: agentId, name: item.agent.name, ...(avatar && { avatar: avatar.startsWith("/api/rooms/") ? relay + avatar : avatar }) },
      place: { ...item.place, ...(room && { room: { ...room, id: addGatewaySuffix(room.id, gatewayName) } }) },
      href: localHref(item.href, gatewayName),
    }];
  });
  return { ...list, items: suffixed(list.items), closed: suffixed(list.closed ?? []) };
}
