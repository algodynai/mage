import { createEffect, createSignal, onCleanup } from "solid-js";
import type { AgentConversationDetail } from "@mage/shared/types";
import { fetchAgentConversation } from "../../api/agent-runs";
import { subscribeToRealtime } from "../../api/realtime-client";

/** The loaded conversation and its live refresh. */
export function createConversationState(id: string) {
  const [data, setData] = createSignal<AgentConversationDetail>();
  const [absent, setAbsent] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [revision, setRevision] = createSignal(0);
  const lifetime = new AbortController();
  let reading = false;
  let again = false;

  async function refresh(): Promise<void> {
    if (lifetime.signal.aborted || absent()) return;
    if (reading) { again = true; return; }
    reading = true;
    try {
      const next = await fetchAgentConversation(id, AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]));
      if (lifetime.signal.aborted) return;
      setFailed(false);
      setAbsent(next === null);
      setData(next ?? undefined);
    } catch {
      if (!lifetime.signal.aborted) setFailed(true);
    } finally {
      reading = false;
      if (again) { again = false; void refresh(); }
    }
  }
  const reread = () => {
    setRevision((value) => value + 1);
    void refresh();
  };

  // At most one read per second for events.
  let lastRead = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      lastRead = Date.now();
      reread();
    }, Math.max(0, lastRead + 1000 - Date.now()));
  };
  const unsubscribe = subscribeToRealtime({
    interests: [{ type: "agent_runs" }],
    onEvent: (event) => { if (event.type === "agent_run_changed") changed(); },
    onReconnect: changed,
  });

  const live = () => !!data() && data()!.endedAt === undefined;
  createEffect(() => {
    if (!live()) return;
    const poll = setInterval(() => void refresh(), 5000);
    onCleanup(() => clearInterval(poll));
  });
  onCleanup(() => {
    lifetime.abort();
    clearTimeout(timer);
    unsubscribe();
  });
  void refresh();

  return { data, absent, failed, revision, live, refresh };
}
