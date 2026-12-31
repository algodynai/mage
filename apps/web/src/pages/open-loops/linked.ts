import { rawAgentId, type GatewayName } from "../../api/gateway";
import type { OpenLoop } from "../../api/open-loops";

/** What the link to the place of an item says, and the calls of a linked item: its IDs and its failures. */

const memoryLinks = { chat: "Open chat", room: "Open room", runs: "Open runs" };

export function linkLabel({ kind, opens }: OpenLoop["place"]) {
  if (kind === "memory") return memoryLinks[opens!];
  return kind === "main" ? "Open chat" : kind === "room" ? "Open room" : "Open thread";
}

/** The room of an item, as the room calls take it. */
export const roomOf = ({ place, gateway }: OpenLoop) => ({ id: rawAgentId(place.room!.id, gateway), gateway });

/** The relay codes of a gateway that is away, or whose link ended. The room calls give `message` or `error`. */
const away = ["gateway_offline", "remote_timeout", "unknown_gateway", "relay_unavailable"];

/** What a failed call says when the gateway that it went to does not answer. The page never shows the codes. */
export async function at<T>(gateway: GatewayName, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const { name, message } = error as Error;
    if (gateway !== undefined && (name === "TimeoutError" || away.includes(message))) {
      throw new Error(`The gateway “${gateway}” did not answer.`);
    }
    throw error;
  }
}
