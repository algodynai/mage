import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { AgentRun, AgentRunDetail, AskableAgentsResponse, WsAgentRunChangedEvent } from "@mage/shared/types";
import { fetchAgentRunList, fetchAskableAgents } from "../../api/agent-runs";
import { agentRunIsLive } from "./agent-run-status";
import type { TraceDisclosures } from "./TraceView";

/** One run on the stack, with what Back must restore. */
export type OpenAgentRun = {
  run: Pick<AgentRun, "id" | "agentId" | "name" | "avatar" | "gateway" | "callerAgentId">;
  disclosures: TraceDisclosures;
  scrollTop: number;
  detail?: AgentRunDetail;
  /** The run whose row gets the focus when this run shows again. */
  returnTo?: string;
};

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
  const [stack, setStack] = createSignal<OpenAgentRun[]>([]);
  const [revision, setRevision] = createSignal(0);
  const list = { scrollTop: 0, instructionsOpen: false, returnTo: undefined as string | undefined };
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

  const entry = (run: OpenAgentRun["run"]): OpenAgentRun => ({ run, disclosures: new Map(), scrollTop: 0 });

  return {
    agentId, listed, list, failed, absent, askable, refresh, readAskable, revision,
    loaded: () => runs() !== undefined,
    workingCount: () => listed().filter((run) => run.status === "working").length,
    todayCount: () => listed().filter((run) => run.startedAt >= startOfDay(0)).length,
    changed(event: WsAgentRunChangedEvent) {
      const involved = !event.agentId || event.agentId === agentId;
      // A nested run can be open although the chat agent has no part in it.
      if (!involved && event.runId !== stack().at(-1)?.run.id) return;
      setRevision((value) => value + 1);
      if (involved) void refresh();
    },
    top: () => stack().at(-1),
    parent: () => stack().at(-2),
    /** Replaces the stack: one run, or the list. */
    show(run?: OpenAgentRun["run"]) {
      if (run) list.returnTo = run.id;
      else if (!stack().length) return;
      setStack(run ? [entry(run)] : []);
    },
    /** Puts a run on top of the list or of the open run. */
    push(run: OpenAgentRun["run"]) {
      const current = stack().at(-1);
      if (current) current.returnTo = run.id;
      else list.returnTo = run.id;
      setStack([...stack(), entry(run)]);
    },
    back() { setStack(stack().slice(0, -1)); },
  };
}

export type AgentConversations = ReturnType<typeof createAgentConversations>;
