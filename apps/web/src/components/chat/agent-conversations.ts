import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { AgentRun, AskableAgentsResponse, WsAgentRunChangedEvent } from "@mage/shared/types";
import { fetchAgentRunList, fetchAskableAgents } from "../../api/agent-runs";
import { agentRunIsLive } from "./agent-run-status";
import { createAgentRunStack } from "./agent-run-stack";

function startOfDay(daysAgo: number) {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - daysAgo);
  return date.getTime();
}

/** The Agent Conversations of one agent: its runs, whom it can ask, and the stack of open runs. */
export function createAgentConversations(agentId: string) {
  const [runs, setRuns] = createSignal<AgentRun[]>();
  const [failed, setFailed] = createSignal(false);
  const [absent, setAbsent] = createSignal(false);
  const [askable, setAskable] = createSignal<AskableAgentsResponse>();
  const [revision, setRevision] = createSignal(0);
  const list = { scrollTop: 0, instructionsOpen: false, returnTo: undefined as string | undefined };
  const stack = createAgentRunStack(list);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const signal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(4500)]);

  const listed = createMemo(() => (runs() ?? [])
    .filter((run) => agentRunIsLive(run) || run.startedAt >= startOfDay(6))
    .sort((a, b) => Number(agentRunIsLive(b)) - Number(agentRunIsLive(a)) || b.startedAt - a.startedAt));
  let reading = 0;
  async function refresh() {
    if (lifetime.signal.aborted || absent()) return;
    const read = ++reading;
    try {
      const items = await fetchAgentRunList(agentId, signal());
      if (lifetime.signal.aborted || read !== reading) return;
      setAbsent(items === null);
      setRuns(items ?? []);
      setFailed(false);
    } catch {
      if (!lifetime.signal.aborted) setFailed(true);
    }
  }
  async function readAskable() {
    try {
      const value = await fetchAskableAgents(agentId, signal());
      if (!lifetime.signal.aborted) setAskable(value?.agents ? value : undefined);
    } catch {
      // Keep the last answer.
    }
  }
  const live = createMemo(() => listed().some(agentRunIsLive));
  createEffect(() => {
    if (!live()) return;
    const poll = setInterval(() => void refresh(), 5000);
    onCleanup(() => clearInterval(poll));
  });
  void refresh();

  return {
    agentId, listed, list, failed, absent, askable, refresh, readAskable, revision,
    loaded: () => runs() !== undefined,
    workingCount: () => listed().filter((run) => run.status === "working").length,
    todayCount: () => listed().filter((run) => run.startedAt >= startOfDay(0)).length,
    changed(event: WsAgentRunChangedEvent) {
      const involved = !event.agentId || event.agentId === agentId;
      // A nested run can be open although the chat agent has no part in it.
      if (!involved && event.runId !== stack.top()?.run.id) return;
      setRevision((value) => value + 1);
      if (involved) void refresh();
    },
    ...stack,
  };
}

export type AgentConversations = ReturnType<typeof createAgentConversations>;
