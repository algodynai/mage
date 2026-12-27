import { createEffect, createMemo, createSignal, getOwner, on, onCleanup, runWithOwner, type Accessor } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import type { AgentConversation, AgentConversationRunsResponse, AgentConversationsResponse, AgentRun } from "@mage/shared/types";
import { fetchAgentConversationPage } from "../../api/agent-runs";
import { fetchGatewayList } from "../../api/gateway";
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
type Meta = Pick<AgentConversationsResponse, "user" | "counts" | "agents" | "live" | "access">;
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

/** The pages of one gateway, and their refresh. `gateway` names a linked one, which lists what started there. */
function createConversationReader(gateway: string | undefined, filter: Accessor<AgentConversationsFilter>) {
  const [loaded, setLoaded] = createSignal<Loaded>();
  const [meta, setMeta] = createSignal<Meta>();
  const [absent, setAbsent] = createSignal(false);
  // The browser time of the first failed read since the last good one.
  const [failedSince, setFailedSince] = createSignal<number>();
  const failed = () => failedSince() !== undefined;
  const [moreState, setMoreState] = createSignal<"idle" | "loading" | "failed">("idle");
  const lifetime = new AbortController();
  // The access changed, and the loaded pages are not read again yet.
  let outdated = false;

  /** The local gateway has no page, or a linked one is "not there": it has no entries, and it can come back. */
  function gone(wanted: AgentConversationsFilter) {
    if (!gateway) return void setAbsent(true);
    // A read in flight can bring the entries back. Drop its answer.
    drop();
    setMoreState("idle");
    setFailedSince(undefined);
    setMeta(undefined);
    setLoaded({ filter: wanted, conversations: [], runs: [] });
  }

  async function read({ view, agent, q }: AgentConversationsFilter, before?: string): Promise<Read | null> {
    const query = { agent, q, before };
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
    const response = await fetchAgentConversationPage(view, query, signal, gateway);
    // An older linked gateway ignores `started=here` and sends no `live`: its part would replace a whole conversation.
    if (!response || (gateway && !response.live)) return null;
    const { user, counts, agents, live = [], access, next } = response;
    if (meta() && meta()!.access !== access) outdated = true;
    return {
      meta: { user, counts, agents, live, access },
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
  /** Makes each read in flight stale. */
  function drop() {
    generation += 1;
    reading = false;
    again = false;
  }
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
      if (!result) return void gone(wanted);
      setMeta(result.meta);
      setFailedSince(undefined);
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
      setFailedSince((since) => since ?? Date.now());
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
    drop();
    setMoreState("idle");
    if (!gateway) setFailedSince(undefined);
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
      if (!result) return void gone(before.filter);
      // The loaded pages can hold runs that the viewer can no longer see. Read them again first.
      if (result.meta.access !== meta()?.access) {
        setMoreState("idle");
        // A read in flight can hold the old access. Drop its answer.
        drop();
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
      if (current !== generation || lifetime.signal.aborted) return;
      if (!gateway) return void setMoreState("failed");
      // A linked gateway fails as for a refresh: it shows its line, sets no limit and is read again.
      setMoreState("idle");
      setFailedSince((since) => since ?? Date.now());
    }
  }

  // At most one read per second for events.
  const changedRuns = new Set<string>();
  let lastEventRead = 0;
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  /** `own`: the event is from the gateway of this reader. An unknown run of another one reads no older page again. */
  function changed(runId: string, own: boolean) {
    const loadedRuns = () => [...loaded()?.runs ?? [], ...loaded()?.conversations.flatMap((item) => item.runs) ?? []];
    if (own || loadedRuns().some((run) => run.id === runId)) changedRuns.add(runId);
    if (eventTimer !== undefined) return;
    eventTimer = setTimeout(() => {
      eventTimer = undefined;
      lastEventRead = Date.now();
      void refresh();
    }, Math.max(0, lastEventRead + 1000 - Date.now()));
  }
  const live = createMemo(() => !!meta()?.counts.conversations
    || !!loaded()?.conversations.some((item) => item.endedAt === undefined)
    || !!loaded()?.runs.some(agentRunIsLive));
  // A linked gateway that failed is read again, also when nothing of it is live.
  const interval = createMemo(() => live() ? 5000 : gateway && failed() ? 30_000 : undefined);
  createEffect(() => {
    const wait = interval();
    if (!wait) return;
    const poll = setInterval(() => void refresh(), wait);
    onCleanup(() => clearInterval(poll));
  });

  onCleanup(() => {
    lifetime.abort();
    clearTimeout(eventTimer);
  });

  return { gateway, loaded, meta, absent, failed, failedSince, moreState, pageable, live, refresh, loadMore, changed };
}

type ConversationReader = ReturnType<typeof createConversationReader>;

/** The merged entry of a linked reader. `link` names its gateway. */
export type ListedConversation = AgentConversation & { link?: string; originOffline?: { gateway: string; offlineSince: number } };
export type ListedRun = AgentRun & { link?: string };

/** The entries of one reader, marked with its gateway. While it fails, its live runs show as offline. */
function listed(reader: ConversationReader): { conversations: ListedConversation[]; runs: ListedRun[] } {
  const { conversations, runs } = reader.loaded()!;
  const link = reader.gateway;
  if (!link) return { conversations, runs };
  const offlineSince = reader.failedSince();
  const mark = (run: AgentRun): ListedRun => offlineSince !== undefined && run.gateway === link && agentRunIsLive(run)
    ? { ...run, link, offlineSince } : { ...run, link };
  return {
    runs: runs.map(mark),
    conversations: conversations.map((item) => ({
      ...item, link, runs: item.runs.map(mark),
      ...(offlineSince !== undefined && item.origin.agentId.endsWith(`@${link}`) && { originOffline: { gateway: link, offlineSince } }),
    })),
  };
}

/**
 * One list from the lists of several readers. A later reader replaces an entry with the same ID. While a reader
 * has more pages, no ended entry older than its last one shows, and that reader is the one to read more from.
 */
function mergeReaders<T extends { id: string }>(
  lists: { reader: ConversationReader; items: T[] }[], order: (a: T, b: T) => number, ended: (item: T) => boolean,
) {
  let limit: { item: T; reader: ConversationReader } | undefined;
  for (const { reader, items } of lists) {
    const item = items.at(-1);
    if (item && reader.loaded()!.next && !reader.failed() && (!limit || order(item, limit.item) < 0)) limit = { item, reader };
  }
  const items = merge(lists[0]!.items, lists.slice(1).flatMap((list) => list.items), order)
    .filter((item) => !limit || !ended(item) || order(item, limit.item) <= 0);
  return { items, more: limit?.reader };
}

/** One conversation and one agent count once, on whichever gateways they are. */
function mergeMeta(local: Meta, linked: Meta[]): Meta {
  if (!linked.length) return local;
  const all = [local, ...linked];
  const live = [...new Set(all.flatMap((meta) => meta.live))];
  const agents = new Map<string, Meta["agents"][number]>();
  for (const agent of all.flatMap((meta) => meta.agents)) {
    const known = agents.get(agent.agentId);
    agents.set(agent.agentId, known ? { ...known, working: known.working ?? agent.working } : agent);
  }
  const sorted = [...agents.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { ...local, live, agents: sorted,
    counts: { conversations: live.length, agents: sorted.filter((agent) => agent.working).length } };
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

  const local = createConversationReader(undefined, filter);
  const [linked, setLinked] = createSignal<ConversationReader[]>();
  const owner = getOwner();
  const lifetime = new AbortController();
  void fetchGatewayList(lifetime.signal)
    .then((list) => list.state === "ready" ? list.names : [])
    // Without the list, the page shows what this computer has.
    .catch(() => [])
    .then((names) => {
      if (!lifetime.signal.aborted) runWithOwner(owner, () => setLinked(names.map((name) => createConversationReader(name, filter))));
    });

  const answersFilter = (reader: ConversationReader, wanted: AgentConversationsFilter) =>
    !!reader.loaded() && filterKey(reader.loaded()!.filter) === filterKey(wanted);
  const merged = createMemo(() => {
    const own = local.loaded();
    if (!own) return;
    const lists = [local, ...(linked() ?? []).filter((reader) => answersFilter(reader, own.filter))]
      .map((reader) => ({ reader, ...listed(reader) }));
    const conversations = mergeReaders(lists.map(({ reader, conversations }) => ({ reader, items: conversations })),
      byConversation, (item) => !isLive(item));
    const runs = mergeReaders(lists.map(({ reader, runs }) => ({ reader, items: runs })), byRun, (item) => !isLive(item));
    return { filter: own.filter, conversations: conversations.items, runs: runs.items, more: conversations.more ?? runs.more };
  });
  const meta = createMemo(() => {
    const own = local.meta();
    return own && mergeMeta(own, (linked() ?? []).flatMap((reader) => reader.meta() ?? []));
  });
  /** Each reader answered the filter or failed, so an empty list is a fact. */
  const settled = () => !!linked()?.every((reader) => reader.failed() || answersFilter(reader, filter()));

  const readers = () => [local, ...linked() ?? []];
  const unsubscribe = subscribeToRealtime({
    // `status` makes the gateway open its links, so that events of linked gateways arrive.
    interests: [{ type: "agent_runs" }, { type: "status" }],
    onEvent: (event) => {
      if (event.type !== "agent_run_changed") return;
      const source = linked()?.find((reader) => event.agentId?.endsWith(`@${reader.gateway}`))?.gateway;
      for (const reader of readers()) reader.changed(event.runId, reader.gateway === source);
    },
    // A lost connection can hide any event, so it counts as one that names no loaded run.
    onReconnect: () => {
      for (const reader of readers()) reader.changed("", true);
    },
  });

  onCleanup(() => {
    lifetime.abort();
    unsubscribe();
  });

  return {
    filter, loaded: merged, meta, settled, absent: local.absent, failed: local.failed, refresh: local.refresh,
    live: () => readers().some((reader) => reader.live()),
    /** The linked gateways that did not answer. */
    unanswered: () => (linked() ?? []).filter((reader) => reader.failed()),
    moreState: () => merged()?.more?.moreState() ?? "idle",
    pageable: () => !!merged()?.more?.pageable(),
    loadMore: () => merged()?.more?.loadMore(),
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
