import type { WebCompletion, WsAgentRunChangedEvent, WsFeedMessage, WsRoomFeedMessage, WsSubagentChangedEvent } from "@mage/shared/types";
import { API_BASE, apiFetch } from "./core";
import { getWsUrl, type WsStreamEvent } from "./ws";

export type RealtimeInterest =
  | { type: "session"; agentId: string; sessionKey: string; sessionId?: string; deviceChat?: string }
  | { type: "feed"; agentId: string; limit: number }
  | { type: "room-feed"; roomId: string; threadId?: string; limit: number }
  | { type: "status" }
  | { type: "project"; projectId?: string }
  | { type: "subagents" }
  | { type: "agent_runs" }
  | { type: "orchestrator" };

export type RealtimeEvent =
  | {
      type: "status";
      agentId: string;
      status: "streaming" | "idle";
      sessionId?: string;
      sessionStatus?: "streaming" | "idle";
      completion?: WebCompletion;
    }
  | { type: "agent_activity"; agentId: string }
  | { type: "room_activity" }
  | { type: "sidebar_changed" }
  | { type: "agent_changed"; projectId: string }
  | WsSubagentChangedEvent
  | WsAgentRunChangedEvent
  | { type: `orchestrator.${string}`; [key: string]: unknown }
  | WsStreamEvent
  | WsFeedMessage
  | WsRoomFeedMessage;

export type SubscribeToRealtimeOptions = {
  interests: RealtimeInterest[];
  onEvent: (event: RealtimeEvent) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (error: string) => void;
  onReconnect?: () => void;
  reconnect?: boolean;
  socketFactory?: (url: string) => WebSocket;
};

function hasInterest(
  interests: RealtimeInterest[],
  type: RealtimeInterest["type"]
): boolean {
  return interests.some((interest) => interest.type === type);
}

function matchesProject(
  interests: RealtimeInterest[],
  event: { projectId?: string }
): boolean {
  const projectInterests = interests.filter(
    (interest): interest is Extract<RealtimeInterest, { type: "project" }> =>
      interest.type === "project"
  );
  if (projectInterests.length === 0) return false;
  return projectInterests.some(
    (interest) => !interest.projectId || interest.projectId === event.projectId
  );
}

function shouldDeliver(
  interests: RealtimeInterest[],
  event: RealtimeEvent
): boolean {
  if (event.type === "feed_snapshot" || event.type === "feed_delta" || event.type === "feed_end") {
    return interests.some((interest) => "roomId" in event
      ? interest.type === "room-feed" && interest.roomId === event.roomId && interest.threadId === event.threadId
      : interest.type === "feed" && interest.agentId === event.agentId);
  }
  if (event.type === "status" || event.type === "agent_activity" || event.type === "room_activity" || event.type === "sidebar_changed") {
    return hasInterest(interests, "status");
  }
  if (event.type === "agent_changed") {
    return matchesProject(interests, event);
  }
  if (event.type === "subagent_changed") {
    return hasInterest(interests, "subagents");
  }
  if (event.type === "agent_run_changed") {
    return hasInterest(interests, "agent_runs");
  }
  if (event.type.startsWith("orchestrator.")) {
    return hasInterest(interests, "orchestrator");
  }
  if (event.type === "error") return true;
  return hasInterest(interests, "session");
}

async function readSignInState(): Promise<void> {
  // A late import: a static one makes a cycle, because the capabilities module imports the API index.
  const { capabilities, reloadCapabilities } = await import("../lib/capabilities");
  if (!capabilities.multiUser) await reloadCapabilities();
  // A multi-user gateway ended the session of this link device. It answers the read with no user.
  else if (capabilities.remoteAccess === "device" && !(await reloadCapabilities()).user) {
    const { loadApp } = await import("../lib/load-app");
    loadApp("login");
  }
}

/**
 * A browser hides why it refused an upgrade. A device whose session ended learns it from this request: the fetch
 * helper records the refusal. A failure of the network changes nothing.
 */
async function askWhetherSignedIn(): Promise<void> {
  const { capabilities } = await import("../lib/capabilities");
  if (capabilities.remoteAccess !== "device") return;
  if (capabilities.multiUser) await readSignInState();
  else await apiFetch(`${API_BASE}/capabilities`);
}

/** The stop function of a subscription. `send` writes one message on its socket. */
export type RealtimeSubscription = (() => void) & { send: (message: unknown) => boolean };

export function subscribeToRealtime({
  interests,
  onEvent,
  onOpen,
  onClose,
  onError,
  onReconnect,
  reconnect = true,
  socketFactory = (url) => new WebSocket(url),
}: SubscribeToRealtimeOptions): RealtimeSubscription {
  let ws: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let closed = false;
  let connectedOnce = false;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const scheduleReconnect = () => {
    if (closed || !reconnect || reconnectTimer !== undefined) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, 1000);
  };

  const sendSubscriptions = (socket: WebSocket) => {
    for (const interest of interests) {
      if (interest.type === "session") {
        socket.send(
          JSON.stringify({
            type: "subscribe",
            agentId: interest.agentId,
            sessionKey: interest.sessionKey,
            ...(interest.sessionId ? { sessionId: interest.sessionId } : {}),
            ...(interest.deviceChat ? { deviceChat: interest.deviceChat } : {}),
          })
        );
      } else if (interest.type === "feed") {
        socket.send(JSON.stringify({ type: "subscribeFeed", agentId: interest.agentId, limit: interest.limit }));
      } else if (interest.type === "room-feed") {
        socket.send(JSON.stringify({ type: "subscribeRoomFeed", roomId: interest.roomId, ...(interest.threadId ? { threadId: interest.threadId } : {}), limit: interest.limit }));
      } else if (interest.type === "status") {
        socket.send(JSON.stringify({ type: "subscribeStatus" }));
      }
    }
  };

  const connect = () => {
    if (closed) return;
    const socket = socketFactory(getWsUrl());
    ws = socket;
    let opened = false;

    socket.onopen = () => {
      opened = true;
      sendSubscriptions(socket);
      onOpen?.();
      if (connectedOnce) onReconnect?.();
      connectedOnce = true;
    };

    socket.onmessage = (event) => {
      const payload = JSON.parse(event.data) as RealtimeEvent;
      if (shouldDeliver(interests, payload)) onEvent(payload);
    };

    socket.onerror = () => {
      onError?.("Realtime subscription connection error");
    };

    socket.onclose = (event) => {
      if (ws === socket) ws = null;
      // 1008 is a refused socket. In a single-user app it means that multi-user is now on, so sign-in is necessary.
      if (event?.code === 1008) void readSignInState().catch(() => undefined);
      else if (!opened && !closed) void askWhetherSignedIn().catch(() => undefined);
      if (!closed) onClose?.();
      scheduleReconnect();
    };
  };

  connect();

  const send = (message: unknown): boolean => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  };

  const stop = () => {
    closed = true;
    clearReconnectTimer();
    const socket = ws;
    ws = null;
    if (!socket) return;
    if (socket.readyState === WebSocket.OPEN) {
      if (hasInterest(interests, "feed")) {
        socket.send(JSON.stringify({ type: "unsubscribeFeed" }));
      }
      if (hasInterest(interests, "session")) {
        socket.send(JSON.stringify({ type: "unsubscribe" }));
      }
      if (hasInterest(interests, "status")) {
        socket.send(JSON.stringify({ type: "unsubscribeStatus" }));
      }
    }
    socket.close();
  };
  return Object.assign(stop, { send });
}
