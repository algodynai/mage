import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import type { AgentConversation, AgentConversationRunsResponse, AgentConversationsResponse, AgentRun } from "@mage/shared/types";
import { fetchAgentConversationPage } from "../../api/agent-runs";
import { subscribeToRealtime } from "../../api/realtime-client";
import { agentRunIsLive } from "../../components/chat/agent-run-status";

export type AgentConversationsView = "conversations" | "runs";
export type AgentConversationsFilter = { view: AgentConversationsView; agent: string; q: string };

/** The loaded pages of one view and filter. `filter` can be older than the URL while the next one loads. */
type Loaded = {
  filter: AgentConversationsFilter;
  conversations: AgentConversation[];
  runs: AgentRun[];
  next?: string;
};
type Meta = Pick<AgentConversationsResponse, "user" | "counts" | "agents" | "access">;
type Read = { meta: Meta; conversations: AgentConversation[]; runs: AgentRun[]; next?: string };

const filterKey = (filter: AgentConversationsFilter) => JSON.stringify([filter.view, filter.agent, filter.q]);

/** Equal times: the highest ID first, as the gateway orders its pages. */
const byId = (a: { id: string }, b: { id: string }) => Number(a.id < b.id) - Number(a.id > b.id);
/** Running first, newest start first. Then ended, newest end first. */
const byConversation = (a: AgentConversation, b: AgentConversation) =>
  (a.endedAt === undefined || b.endedAt === undefined
    ? Number(b.endedAt === undefined) - Number(a.endedAt === undefined) || b.startedAt - a.startedAt
    : b.endedAt - a.endedAt) || byId(a, b);
/** Live runs first. Newest start first in both parts. */
const byRun = (a: AgentRun, b: AgentRun) => 
  Number(agentRunIsLive(b)) - Number(agentRunIsLive(a)) || b.startedAt - a.startedAt || byId(a, b);

/** A new state replaces the old one, and an entry never shows twice. */
function merge<T extends { id: string }>(loaded: T[], read: T[], order: (a: T, b: T) => number): T[] {
  return [...new Map([...loaded, ...read].map((item) => [item.id, item])).values()].sort(order);
}

type Entries = Pick<Loaded, "conversations" | "runs">;

const isLive = (item: AgentConversation | AgentRun) => "runs" in item ? item.endedAt === undefined : agentRunIsLive(item);

/** The read pages reach the loaded ones: an ended entry is at the same position in both. The last page always does. */
function overlaps(loaded: Loaded, read: Read): boolean {
  const reaches = <T extends AgentConversation | AgentRun>(old: T[], items: T[], order: (a: T, b: T) => number) =>
    items.some((item) => old.some((entry) => entry.id === item.id && !isLive(entry) && order(entry, item) === 0));
  return !read.next
    || reaches(loaded.conversations, read.conversations, byConversation)
    || reaches(loaded.runs, read.runs, byRun);
}

/** The loaded entries below the read range. They stay, because the read does not speak for them. */
function below(loaded: Loaded, read: Read): Entries {
  const rest = <T extends { id: string }>(old: T[], items: T[], order: (a: T, b: T) => number) => {
    const last = [...items].sort(order).at(-1);
    const ids = new Set(items.map((item) => item.id));
    return read.next && last ? old.filter((entry) => !ids.has(entry.id) && order(entry, last) > 0) : [];
  };
  return { conversations: rest(loaded.conversations, read.conversations, byConversation), runs: rest(loaded.runs, read.runs, byRun) };
}

/** The read goes at least as far down as the loaded entries, so none of them drops off the end. */
function covers(loaded: Loaded, read: Read): boolean {
  const reaches = <T,>(old: T[], items: T[], order: (a: T, b: T) => number) => {
    const end = [...old].sort(order).at(-1);
    const last = [...items].sort(order).at(-1);
    return !end || (!!last && order(last, end) >= 0);
  };
  return !read.next
    || (reaches(loaded.conversations, read.conversations, byConversation) && reaches(loaded.runs, read.runs, byRun));
}

/**
 * The server holds other entries than the loaded ones: an entry of the read range is gone, or an event names a
 * conversation below that range (a rename can take it out of the search).
 */
function membershipChanged(loaded: Loaded, read: Read, events: Set<string>): boolean {
  const rest = below(loaded, read);
  const kept = new Set([...read.conversations, ...read.runs, ...rest.conversations, ...rest.runs].map((item) => item.id));
  if ([...loaded.conversations, ...loaded.runs].some((item) => !kept.has(item.id))) return true;
  // A rename names the last run of its conversation, loaded or not, and can bring older entries into a search.
  const listed = new Set([read, rest].flatMap(({ conversations, runs }) => [...runs, ...conversations.flatMap((item) => item.runs)])
    .map((run) => run.id));
  if (rest.conversations.length + rest.runs.length && [...events].some((id) => loaded.filter.q || !listed.has(id))) return true;
  const named = new Set([...loaded.runs, ...loaded.conversations.flatMap((item) => item.runs)]
    .filter((run) => events.has(run.id)).map((run) => run.conversationId));
  return rest.conversations.some((item) => item.runs.some((run) => events.has(run.id)) || named.has(item.id))
    || rest.runs.some((run) => named.has(run.conversationId));
}

/** The URL, the loaded pages and the live refresh of the Agent Conversations page. */
export function createAgentConversationsPage() {
  const [params, setParams] = useSearchParams<{ view?: string; agent?: string; q?: string }>();
  const urlFilter = (): AgentConversationsFilter => ({
    view: params.view === "runs" ? "runs" : "conversations",
    agent: String(params.agent ?? ""),
    q: String(params.q ?? ""),
  });
  const filter = createMemo(urlFilter, urlFilter(), { equals: (a, b) => filterKey(a) === filterKey(b) });

  const [loaded, setLoaded] = createSignal<Loaded>();
  const [meta, setMeta] = createSignal<Meta>();
  const [absent, setAbsent] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [moreState, setMoreState] = createSignal<"idle" | "loading" | "failed">("idle");
  const [revision, setRevision] = createSignal(0);
  const lifetime = new AbortController();
  // The access changed, and the loaded pages are not read again yet.
  let outdated = false;

  async function read({ view, agent, q }: AgentConversationsFilter, before?: string): Promise<Read | null> {
    const query = { agent, q, before };
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
    const response = await fetchAgentConversationPage(view, query, signal);
    if (!response) return null;
    const { user, counts, agents, access, next } = response;
    if (meta() && meta()!.access !== access) outdated = true;
    return {
      meta: { user, counts, agents, access },
      next,
      conversations: view === "runs" ? [] : [...(response as AgentConversationsResponse).running, ...response.items as AgentConversation[]],
      runs: view === "runs" ? (response as AgentConversationRunsResponse).items : [],
    };
  }

  /** The first page, and more pages until `enough` says so or there are no more. */
  async function readPages(wanted: AgentConversationsFilter, enough: (read: Read) => boolean): Promise<Read | null> {
    const first = await read(wanted);
    if (!first) return null;
    let { conversations, runs, next } = first;
    while (next && !enough({ meta: first.meta, conversations, runs, next })) {
      const more = await read(wanted, next);
      if (!more) return null;
      // The earlier pages can hold runs that the viewer can no longer see.
      if (more.meta.access !== first.meta.access) return readPages(wanted, enough);
      conversations = merge(conversations, more.conversations, byConversation);
      runs = merge(runs, more.runs, byRun);
      next = more.next;
    }
    return { meta: first.meta, conversations, runs, next };
  }

  // Only the newest read counts. A filter change makes every older one stale.
  let generation = 0;
  let reading = false;
  let again = false;
  async function refresh(): Promise<void> {
    if (lifetime.signal.aborted || absent()) return;
    if (reading) { again = true; return; }
    reading = true;
    const current = generation;
    const wanted = filter();
    const stale = () => current !== generation || lifetime.signal.aborted;
    try {
      const before = loaded();
      const same = before && filterKey(before.filter) === filterKey(wanted) ? before : undefined;
      const events = new Set(changedRuns);
      changedRuns.clear();
      let result = await readPages(wanted, (read) => !same || overlaps(same, read));
      if (stale()) return;
      // "Load more" can have added a page while this read ran.
      const now = loaded();
      let keep = same && now && filterKey(now.filter) === filterKey(wanted) ? now : undefined;
      const previousMeta = meta();
      if (keep && result && (membershipChanged(keep, result, events)
        // Older pages can hold runs that the viewer can no longer see.
        || (previousMeta && previousMeta.access !== result.meta.access))) {
        const dropped = keep;
        keep = undefined;
        if (!covers(dropped, result)) result = await readPages(wanted, (read) => covers(dropped, read));
        if (stale()) return;
      }
      if (!result) return void setAbsent(true);
      setMeta(result.meta);
      setFailed(false);
      const rest = keep && below(keep, result);
      const older = !!rest && rest.conversations.length + rest.runs.length > 0;
      outdated = false;
      setLoaded({
        filter: wanted,
        conversations: merge(rest?.conversations ?? [], result.conversations, byConversation),
        runs: merge(rest?.runs ?? [], result.runs, byRun),
        next: older ? keep!.next : result.next,
      });
    } catch {
      if (stale()) return;
      setFailed(true);
      // Old entries of another filter would read as the answer to this one.
      // After an access change, they can hold runs that the viewer can no longer see.
      if (outdated || (loaded() && filterKey(loaded()!.filter) !== filterKey(wanted))) setLoaded(undefined);
    } finally {
      if (current === generation) {
        reading = false;
        if (again) { again = false; void refresh(); }
      }
    }
  }

  createEffect(on(filter, (next, previous) => {
    generation += 1;
    reading = false;
    again = false;
    setMoreState("idle");
    setFailed(false);
    if (previous && previous.view !== next.view) setLoaded(undefined);
    void refresh();
  }));

  /** The loaded pages can continue only while they answer the filter of the URL. */
  const pageable = () => !!loaded() && filterKey(loaded()!.filter) === filterKey(filter());
  async function loadMore() {
    const before = loaded();
    if (!before?.next || !pageable() || moreState() === "loading") return;
    const current = generation;
    setMoreState("loading");
    try {
      const result = await read(before.filter, before.next);
      if (current !== generation || lifetime.signal.aborted) return;
      if (!result) return void setAbsent(true);
      // The loaded pages can hold runs that the viewer can no longer see. Read them again first.
      if (result.meta.access !== meta()?.access) {
        setMoreState("idle");
        // A read in flight can hold the old access. Drop its answer.
        generation += 1;
        reading = false;
        again = false;
        return void refresh();
      }
      const now = loaded();
      // A refresh can have replaced the pages that this one continues.
      if (!now || !pageable() || now.next !== before.next) return void setMoreState("idle");
      setLoaded({
        filter: now.filter,
        conversations: merge(now.conversations, result.conversations, byConversation),
        runs: merge(now.runs, result.runs, byRun),
        next: result.next,
      });
      setMoreState("idle");
    } catch {
      if (current === generation && !lifetime.signal.aborted) setMoreState("failed");
    }
  }

  // At most one read per second for events.
  const changedRuns = new Set<string>();
  let lastEventRead = 0;
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  function changed() {
    if (eventTimer !== undefined) return;
    eventTimer = setTimeout(() => {
      eventTimer = undefined;
      lastEventRead = Date.now();
      setRevision((value) => value + 1);
      void refresh();
    }, Math.max(0, lastEventRead + 1000 - Date.now()));
  }
  const unsubscribe = subscribeToRealtime({
    interests: [{ type: "agent_runs" }],
    onEvent: (event) => {
      if (event.type !== "agent_run_changed") return;
      changedRuns.add(event.runId);
      changed();
    },
    // A lost connection can hide any event, so it counts as one that names no loaded run.
    onReconnect: () => {
      changedRuns.add("");
      changed();
    },
  });

  const live = createMemo(() => !!meta()?.counts.conversations
    || !!loaded()?.conversations.some((item) => item.endedAt === undefined)
    || !!loaded()?.runs.some(agentRunIsLive));
  createEffect(() => {
    if (!live()) return;
    const poll = setInterval(() => void refresh(), 5000);
    onCleanup(() => clearInterval(poll));
  });

  onCleanup(() => {
    lifetime.abort();
    clearTimeout(eventTimer);
    unsubscribe();
  });

  return {
    filter, loaded, meta, absent, failed, moreState, pageable, revision, live, refresh, loadMore,
    /** A change of view or agent adds a history entry. Typing replaces it. */
    navigate(patch: Partial<AgentConversationsFilter>, options?: { replace?: boolean }) {
      const next = { ...filter(), ...patch };
      setParams({
        view: next.view === "runs" ? "runs" : undefined,
        agent: next.agent || undefined,
        q: next.q || undefined,
      }, { replace: options?.replace, scroll: false });
    },
  };
}

export type AgentConversationsPageState = ReturnType<typeof createAgentConversationsPage>;
