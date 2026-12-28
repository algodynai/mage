import { qualifyAgentRoute, type GatewayName } from "../api/gateway";

/** Where the Reconnect controls of a paused job lead. */
export function connectHref(agentId: string, gateway: GatewayName, connectPath: string | undefined) {
  // A remote path names the raw remote agent. It must keep the gateway, or fall back to the Connections panel.
  return (connectPath ? qualifyAgentRoute(connectPath, agentId, gateway) : undefined)
    ?? `/chat/${encodeURIComponent(agentId)}?panel=extensions&tab=connections`;
}
