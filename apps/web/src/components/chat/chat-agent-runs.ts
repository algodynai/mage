import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { AgentConversationSummary, AgentRun, WorkingAgent, WsAgentRunChangedEvent } from "@mage/shared/types";
import { fetchAgentRuns } from "../../api/agent-runs";

export function createChatAgentRuns(agentId: string, conversation: string) {
  const [runs, setRuns] = createSignal<AgentRun[]>([]);
  const [working, setWorking] = createSignal<WorkingAgent[]>([]);
  const [conversations, setConversations] = createSignal<AgentConversationSummary[]>([]);
  const [disabled, setDisabled] = createSignal(false);
  const lifetime = new AbortController();
  const byCall = createMemo(() => new Map(runs().map((run) => [run.toolCallId, run])));
  const byId = createMemo(() => new Map(runs().map((run) => [run.id, run])));
  const active = createMemo(() => !disabled() &&
    (working().length > 0 || runs().some((run) => run.status === "working" || run.status === "waiting")));
  let fetching = false;
  let queued = false;

  async function refresh() {
    if (lifetime.signal.aborted || disabled()) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    try {
      const result = await fetchAgentRuns(agentId, conversation, AbortSignal.any([
        lifetime.signal, AbortSignal.timeout(4500),
      ]));
      if (lifetime.signal.aborted) return;
      setDisabled(result === null);
      setRuns(result?.items ?? []);
      setWorking(result?.working ?? []);
      setConversations(result?.conversations ?? []);
    } catch {
      // Keep the last snapshot while the gateway reconnects.
    } finally {
      fetching = false;
      if (queued) {
        queued = false;
        void refresh();
      }
    }
  }

  void refresh();
  createEffect(() => {
    if (!active()) return;
    const poll = setInterval(() => { void refresh(); }, 5000);
    onCleanup(() => clearInterval(poll));
  });
  onCleanup(() => lifetime.abort());

  return {
    runs, working, conversations, byCall, byId, disabled, refresh,
    changed(event: WsAgentRunChangedEvent) {
      if (event.agentId && event.agentId !== agentId) return;
      void refresh();
    },
  };
}

export type ChatAgentRuns = ReturnType<typeof createChatAgentRuns>;
