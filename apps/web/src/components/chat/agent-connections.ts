import { batch, createComputed, createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  disconnectAgentConnection,
  disconnectMcpConnection,
  fetchAgentConnections,
  fetchAgentMcpConnections,
  type AgentConnection,
} from "../../api/connections";
import type { GatewayName } from "../../api/gateway";
import { onOAuthReturn } from "../../lib/oauth-popup";
import { isSingleUser, type Requester } from "../../lib/requester";

export type ConnectionsState = "loading" | "error" | "ready";
export type ConnectionTeamPermissions = { extensions?: boolean; mcp?: boolean };

/** Number of connection rows that count toward the Connections tab dot. */
export function countNeedingReconnect(input: {
  ready: boolean;
  singleUser: boolean;
  rows: readonly Pick<AgentConnection, "kind" | "needsReconnect">[];
  canConfigureExtensionsTeam?: boolean;
  canConfigureMcpTeam?: boolean;
}): number {
  if (!input.ready) return 0;
  let count = 0;
  for (const row of input.rows) {
    if (row.kind === "extension") continue;
    const reconnect = row.needsReconnect;
    if (!reconnect) continue;
    const canConfigureTeam = row.kind === "mcp" ? input.canConfigureMcpTeam : input.canConfigureExtensionsTeam;
    const personal = !input.singleUser && reconnect.personal;
    const team = reconnect.team && (input.singleUser || canConfigureTeam !== false);
    if (personal || team) count++;
  }
  return count;
}

/**
 * The connections of one agent: sign-ins, API credentials and MCP servers, with
 * loading/error state, disconnect and the dot count. Late answers for an older
 * agent, gateway or user change nothing.
 */
export function createAgentConnections(
  agentId: Accessor<string | undefined>,
  gateway: Accessor<GatewayName>,
  requester: Accessor<Requester>,
  includeMcp: Accessor<boolean> = () => false,
  teamPermissions: Accessor<ConnectionTeamPermissions> = () => ({}),
  onDisconnected?: () => void,
) {
  const [connections, setConnections] = createSignal<AgentConnection[]>([]);
  const [mcpConnections, setMcpConnections] = createSignal<AgentConnection[]>([]);
  const [mainState, setMainState] = createSignal<ConnectionsState>("loading");
  const [mainError, setMainError] = createSignal<string>();
  const [mcpState, setMcpState] = createSignal<ConnectionsState>("ready");
  const [mcpError, setMcpError] = createSignal<string>();
  const [pending, setPending] = createSignal<string>();
  const [actionError, setActionError] = createSignal<string>();
  let requestId = 0;
  // Each visit has its own number. Returning to the same gateway, agent, and user is a new visit, so an answer
  // that started in an older visit changes nothing. The panel closing ends the visit too.
  let visit = 0;
  createComputed(() => { void agentId(); void gateway(); void requester().user?.id; visit++; });
  onCleanup(() => { visit++; requestId++; });

  const refreshFor = async (agent: string, userId: string | undefined, withMcp: boolean) => {
    const host = gateway();
    const currentRequest = ++requestId;
    batch(() => {
      setMainState("loading");
      setMainError(undefined);
      setActionError(undefined);
      setMcpError(undefined);
    });
    if (withMcp) {
      setMcpState("loading");
      void fetchAgentMcpConnections(agent, Boolean(userId), host)
        .then((next) => {
          if (currentRequest !== requestId) return;
          setMcpConnections(next);
          setMcpState("ready");
        })
        .catch((cause) => {
          if (currentRequest !== requestId) return;
          setMcpConnections([]);
          setMcpError(cause instanceof Error ? cause.message : "Failed to load MCP connection status");
          setMcpState("error");
        });
    } else {
      setMcpConnections([]);
      setMcpState("ready");
    }
    try {
      const next = await fetchAgentConnections(agent, host);
      if (currentRequest !== requestId) return;
      setConnections(Array.isArray(next) ? next : []);
      setMainState("ready");
    } catch (cause) {
      if (currentRequest !== requestId) return;
      setConnections([]);
      setMainError(cause instanceof Error ? cause.message : "Failed to load connections");
      setMainState("error");
    }
  };

  const mcpAvailable = () => includeMcp() === true && requester().isExtensionEnabled("mcp");

  createEffect(() => {
    const current = agentId();
    const host = gateway();
    const who = requester();
    const userId = who.user?.id;
    // A remote identity is unknown until its context loads. Do not read personal status before.
    if (host !== undefined && !who.ready) return;
    const withMcp = mcpAvailable();
    batch(() => {
      setConnections([]);
      setMcpConnections([]);
      // A disconnect of the old identity must not leave the new list locked.
      setPending(undefined);
      setActionError(undefined);
      setMainError(undefined);
      setMcpError(undefined);
      setMainState("loading");
      setMcpState(withMcp ? "loading" : "ready");
    });
    if (current) void refreshFor(current, userId, withMcp);
  });

  const refresh = async () => {
    const current = agentId();
    if (!current) return;
    const host = gateway();
    const who = requester();
    if (host !== undefined && !who.ready) return;
    await refreshFor(current, who.user?.id, mcpAvailable());
  };

  const disconnect = async (connection: AgentConnection) => {
    const currentAgent = agentId();
    if (!currentAgent) return;
    const currentGateway = gateway();
    const userId = requester().user?.id;
    const key = `${connection.kind}:${connection.id}`;
    // A late answer of an older gateway, agent, or user changes nothing.
    const mine = visit;
    const same = () => visit === mine && currentAgent === agentId() && currentGateway === gateway() && userId === requester().user?.id;
    setPending(key);
    setActionError(undefined);
    try {
      if (connection.kind === "mcp") await disconnectMcpConnection(currentAgent, connection.id, currentGateway);
      else await disconnectAgentConnection(currentAgent, connection.kind, connection.id, currentGateway);
      if (same()) {
        await refreshFor(currentAgent, userId, mcpAvailable());
        if (same()) onDisconnected?.();
      }
    } catch (cause) {
      if (!same()) return;
      const fallback = connection.kind === "mcp" ? "Failed to disconnect MCP connection" : "Failed to disconnect connection";
      setActionError(cause instanceof Error ? cause.message : fallback);
    } finally {
      if (same()) setPending(undefined);
    }
  };

  onCleanup(onOAuthReturn(() => { void refresh(); }));

  const rows = createMemo<AgentConnection[]>(() => {
    const main = connections();
    return [
      ...main.filter((connection) => connection.kind === "oauth"),
      ...main.filter((connection) => connection.kind === "extension"),
      ...mcpConnections(),
    ];
  });
  const singleUser = () => isSingleUser(requester());
  const dotCount = () => {
    const permissions = teamPermissions();
    return countNeedingReconnect({
      ready: mainState() === "ready",
      singleUser: singleUser(),
      rows: rows(),
      canConfigureExtensionsTeam: permissions.extensions,
      canConfigureMcpTeam: permissions.mcp,
    });
  };

  return {
    rows,
    mainState,
    mainError,
    mcpState,
    mcpError,
    pending,
    actionError,
    refresh,
    disconnect,
    dotCount,
    singleUser,
  };
}

export type AgentConnectionsState = ReturnType<typeof createAgentConnections>;
