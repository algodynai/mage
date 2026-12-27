import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { AgentConversationDetail, AgentConversationRow } from "@mage/shared/types";
import { fetchAgentConversation } from "../../api/agent-runs";
import { subscribeToRealtime } from "../../api/realtime-client";
import { agentRunIsLive } from "../../components/chat/agent-run-status";

/**
 * The loaded conversation and its live refresh. It reads this computer first. A conversation that started on a
 * linked gateway is then read from that home gateway: it has the whole tree. `linkGateway` comes from the
 * address, for a conversation of which this computer has no part.
 */
export function createConversationState(id: string, timeline: () => boolean, linkGateway?: string) {
  const [loaded, setLoaded] = createSignal<AgentConversationDetail>();
  // The browser time of the last answer. The clock of its timeline counts from here.
  const [readAt, setReadAt] = createSignal(0);
  const [absent, setAbsent] = createSignal(false);
  // The browser time of the first failed read since the last good one.
  const [failedSince, setFailedSince] = createSignal<number>();
  const failed = () => failedSince() !== undefined;
  const [revision, setRevision] = createSignal(0);
  /** The home gateway, after it answered. From then on, the page reads only from there. */
  const [home, setHome] = createSignal<string>();
  const [asked, setAsked] = createSignal<string>();
  const lifetime = new AbortController();
  let reading = false;
  let again = false;

  function show(next: AgentConversationDetail | null | undefined) {
    setAbsent(!next);
    setReadAt(Date.now());
    setLoaded(next ?? undefined);
  }

  async function read(): Promise<void> {
    const fetch = (gateway?: string) => fetchAgentConversation(id,
      AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]), timeline(), gateway);
    let part: AgentConversationDetail | null | undefined;
    let gateway = home();
    if (!gateway) {
      part = await fetch();
      if (lifetime.signal.aborted) return;
      gateway = part ? part.origin.gateway : linkGateway;
      setAsked(gateway);
      if (!gateway) return show(part);
      if (part) show(part);
    }
    const whole = await fetch(gateway);
    if (lifetime.signal.aborted) return;
    if (!whole) {
      // "Not there": the part stays, as for a conversation without a link.
      // The details that came from there are read again from this computer.
      // They go first, so that a failed local read cannot keep them.
      if (home()) {
        batch(() => { setHome(undefined); setAsked(undefined); setLoaded(undefined); });
        part = await fetch();
        setRevision((value) => value + 1);
      }
      setAsked(undefined);
      return show(part);
    }
    const first = !home();
    batch(() => {
      // Its home gateway names no gateway of origin. This computer has a link to it, so the page offers Stop.
      show({ ...whole, origin: { ...whole.origin, gateway: undefined } });
      setHome(gateway);
    });
    if (first) setRevision((value) => value + 1);
  }

  async function refresh(): Promise<void> {
    if (lifetime.signal.aborted || absent()) return;
    if (reading) { again = true; return; }
    reading = true;
    try {
      await read();
      if (!lifetime.signal.aborted) setFailedSince(undefined);
    } catch {
      if (!lifetime.signal.aborted) setFailedSince((since) => since ?? Date.now());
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
    // `status` makes the gateway open its links, so that events of linked gateways arrive.
    interests: [{ type: "agent_runs" }, { type: "status" }],
    onEvent: (event) => { if (event.type === "agent_run_changed") changed(); },
    onReconnect: changed,
  });

  /** While the home gateway does not answer, its live runs show as offline since the first failed read. */
  const data = createMemo(() => {
    const value = loaded();
    const gateway = home();
    const offlineSince = failedSince();
    if (!value || !gateway || offlineSince === undefined) return value;
    const mark = <T extends AgentConversationRow>(row: T): T =>
      row.gateway === gateway && agentRunIsLive(row) ? { ...row, offlineSince } : row;
    const next = { ...value, first: mark(value.first), runs: value.runs.map(mark) };
    const timeline = value.timeline;
    if (!timeline) return next;
    // The open bar of each offline run ends there, and its offline bar starts. The clock is that of the gateway.
    const since = timeline.now + Math.max(0, offlineSince - readAt());
    const bars = { ...timeline.bars };
    for (const row of [next.first, ...next.runs]) {
      if (row.offlineSince === undefined || row.gateway !== gateway) continue;
      bars[row.id] = [...(bars[row.id] ?? []).map((bar) => bar.endedAt === undefined ? { ...bar, endedAt: since } : bar),
        { kind: "offline", startedAt: since }];
    }
    return { ...next, timeline: { ...timeline, bars } };
  });
  const live = () => !!data() && data()!.endedAt === undefined;
  const interval = createMemo(() => live() ? 5000 : asked() && failed() ? 30_000 : undefined);
  createEffect(() => {
    const wait = interval();
    if (!wait) return;
    const poll = setInterval(() => void refresh(), wait);
    onCleanup(() => clearInterval(poll));
  });
  onCleanup(() => {
    lifetime.abort();
    clearTimeout(timer);
    unsubscribe();
  });
  createEffect(on(timeline, (wanted) => { if (wanted) void refresh(); }, { defer: true }));
  // After the mount of the page, which tells a narrow column apart.
  queueMicrotask(() => void refresh());

  return {
    data, readAt, absent, failed, failedSince, revision, live, refresh, home,
    /** The linked gateway that did not answer. */
    unanswered: () => failed() ? asked() : undefined,
  };
}
