import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import type { WsDeviceApprovalRequest } from "@mage/shared";
import { DURABLE_MAIN_SESSION_ID } from "@mage/shared/browser";
import { getSessionKey } from "../../api/chat";
import { subscribeToSession } from "../../api/realtime";

type Approval = { request: WsDeviceApprovalRequest; answered: boolean };

/** The requests that wait in the chat where a conversation started. The page subscribes as that chat does. */
export function createConversationApprovals(chat: Accessor<{ agentId: string; conversation: string } | undefined>) {
  const [items, setItems] = createSignal<Approval[]>([]);
  const [connectionLost, setConnectionLost] = createSignal(false);
  let cleanup: (() => void) | undefined;
  let send: ((approvalId: string, approve: boolean) => boolean) | undefined;
  const key = () => {
    const current = chat();
    return current && JSON.stringify([current.agentId, current.conversation]);
  };
  createEffect((previous: string | undefined) => {
    const next = key();
    if (next === previous) return next;
    cleanup?.();
    cleanup = undefined;
    send = undefined;
    setItems([]);
    setConnectionLost(false);
    if (!next) return next;
    const [agentId, conversation] = JSON.parse(next) as [string, string];
    const sessionId = conversation === "main" ? DURABLE_MAIN_SESSION_ID : conversation;
    const subscription = subscribeToSession(agentId, getSessionKey(agentId), {
      // The gateway sends each approval that still waits after each subscribe.
      onConnected: () => { setItems([]); setConnectionLost(false); },
      onDisconnected: () => setConnectionLost(true),
      onDeviceApprovalRequest: (request) => setItems((all) => [
        ...all.filter((item) => item.request.approvalId !== request.approvalId), { request, answered: false },
      ]),
      onDeviceApprovalResolved: (resolved) => setItems((all) => all.filter((item) => item.request.approvalId !== resolved.approvalId)),
    }, sessionId, true, sessionId.startsWith("thread:") ? `session:${sessionId}` : undefined);
    cleanup = subscription;
    send = (approvalId, approve) => !!subscription.send({ type: "device_approval_answer", approvalId, approve });
    return next;
  }, undefined);
  onCleanup(() => cleanup?.());

  return {
    /**
     * The requests of one conversation that show in one run, oldest first. A request of a run that the outline
     * does not have shows in the first agent. One chat can have several conversations at work.
     */
    of: (runId: string, conversationId: string, rows: ReadonlyMap<string, { parentRunId: string | null }>) => items()
      .filter(({ request: { ask } }) => {
        if (ask?.conversationId !== conversationId) return false;
        // This computer does not always know the run that asks for an addition, but it has the run that gets it.
        const asking = ask.addsTo === undefined ? ask.parentRunId ?? ask.viaRunId : rows.get(ask.runId)?.parentRunId;
        return (asking && rows.has(asking) ? asking : "first") === runId;
      })
      .sort((a, b) => a.request.ask!.requestedAt - b.request.ask!.requestedAt),
    connectionLost,
    answer(approvalId: string, approve: boolean) {
      if (!send?.(approvalId, approve)) return;
      setItems((all) => all.map((item) => item.request.approvalId === approvalId ? { ...item, answered: true } : item));
    },
  };
}
