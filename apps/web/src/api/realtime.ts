import type { McpAppView, McpAppViewReference } from "@mage/shared/types";
import type { WsAgentRunChangedEvent, WsSubagentChangedEvent } from "@mage/shared/types";
import type { WsDeviceApprovalRequest, WsDeviceApprovalResolved } from "@mage/shared";
import type { ActiveTurn } from "./agents";
import { dispatchWsEvent, type WsStreamEvent } from "./ws";
import {
  subscribeToRealtime,
  type RealtimeSubscription,
} from "./realtime-client";

export type SubscriptionCallbacks = {
  onText?: (text: string) => void;
  onThinking?: (text: string) => void;
  onToolCall?: (id: string, name: string, args: unknown, parentToolCallId?: string, view?: McpAppView) => void;
  onToolResult?: (
    id: string,
    name: string,
    content: string,
    isError: boolean,
    details?: { diff?: string },
    parentToolCallId?: string,
    view?: McpAppViewReference
  ) => void;
  onToolStart?: (toolName: string) => void;
  onToolEnd?: (toolName: string, isError: boolean) => void;
  onProgress?: (progress: { label: string; current?: number; total?: number; taskId?: string }) => void;
  onFileOutput?: (file: {
    fileId: string;
    filename: string;
    mimeType: string;
    size: number;
  }) => void;
  onActiveTurn?: (snapshot: ActiveTurn, sessionId?: string) => void;
  onDone?: () => void;
  onHistoryUpdated?: (sessionId?: string) => void;
  onSubagentChanged?: (event: WsSubagentChangedEvent) => void;
  onAgentRunChanged?: (event: WsAgentRunChangedEvent) => void;
  onError?: (error: string) => void;
  onDeviceApprovalRequest?: (request: WsDeviceApprovalRequest) => void;
  onDeviceApprovalResolved?: (resolved: WsDeviceApprovalResolved) => void;
  /** The socket opened. It sends the subscription again after a drop. */
  onConnected?: () => void;
  /** The socket closed and the page did not stop it. */
  onDisconnected?: () => void;
  /**
   * A Durable chat gives this. A first connection that loses nothing calls it, not `onHistoryUpdated`.
   * The page read its data a moment before, so it needs no full reload.
   */
  onFirstOpen?: () => void;
};

export function subscribeToSession(
  agentId: string,
  sessionKey: string,
  callbacks: SubscriptionCallbacks,
  sessionId?: string,
  reconnect = false,
  deviceChat?: string,
): RealtimeSubscription {
  // A failed or dropped connection can hide events, so each later open reloads the history.
  let missed = false;
  return subscribeToRealtime({
    interests: [{ type: "session", agentId, sessionKey, sessionId, deviceChat },
      ...(callbacks.onSubagentChanged ? [{ type: "subagents" as const }] : []),
      ...(callbacks.onAgentRunChanged ? [{ type: "agent_runs" as const }] : [])],
    reconnect,
    onOpen: () => {
      callbacks.onConnected?.();
      if (callbacks.onFirstOpen && !missed) callbacks.onFirstOpen();
      else callbacks.onHistoryUpdated?.();
    },
    onClose: () => {
      missed = true;
      callbacks.onDisconnected?.();
    },
    onEvent: (event) => {
      if (event.type === "subagent_changed") {
        callbacks.onSubagentChanged?.(event);
        return;
      }
      if (event.type === "agent_run_changed") {
        callbacks.onAgentRunChanged?.(event);
        return;
      }
      const message = event as { type: string };
      if (message.type === "device_approval_request") {
        callbacks.onDeviceApprovalRequest?.(event as unknown as WsDeviceApprovalRequest);
        return;
      }
      if (message.type === "device_approval_resolved") {
        callbacks.onDeviceApprovalResolved?.(event as unknown as WsDeviceApprovalResolved);
        return;
      }
      dispatchWsEvent(event as WsStreamEvent, callbacks);
    },
    onError: () => callbacks.onError?.("Subscription connection error"),
  });
}
