import { A } from "@solidjs/router";
import { createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { PageToolbar } from "../components/PageToolbar";
import { RemoteAgentMark } from "../components/RemoteAgentMark";
import { ActionMenu, type ActionMenuItem } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { SearchField } from "../components/ui/Filters";
import { Icon } from "../components/ui/Icon";
import { PageHeader } from "../components/ui/PageHeader";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { knownAgents } from "../lib/agent-list";
import { capabilities, capabilitiesFailed, capabilitiesReady, isExtensionEnabled } from "../lib/capabilities";
import { isSuperadmin } from "../lib/roles";
import { ConversationList } from "./agent-conversations/ConversationList";
import { createAgentConversationsPage, type AgentConversationsPageState, type AgentConversationsView } from "./agent-conversations/page-state";
import { RunTable } from "./agent-conversations/RunTable";
import "../components/chat/AgentConversations.css";
import "./AgentConversations.css";

const SEARCH_DELAY_MS = 250;

/** The Agent Conversations page: all conversations or all runs, each a link to its conversation page. */
export function AgentConversations() {
  const page = createAgentConversationsPage();
  return <>
    {/* The page names itself. An empty toolbar keeps the shell from printing its section title in the phone top bar. */}
    <PageToolbar>{null}</PageToolbar>
    <Show when={!page.absent()} fallback={
      <EmptyState variant="page" icon="bot-message-square" title="Agent Conversations isn’t available"
        actions={[{ label: "Open Settings", href: "/settings/general" }]}>
        Turn on Natural conversations in Settings to use it.
      </EmptyState>
    }>
      <AgentConversationsContent page={page} />
    </Show>
  </>;
}

function AgentConversationsContent(props: { page: AgentConversationsPageState }) {
  const page = props.page;

  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!page.live()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });

  let root!: HTMLDivElement;
  /** The title of the entry that holds the element. A tree row goes away with its last live run. */
  const titleKey = (element: HTMLElement) => element.closest("article")?.querySelector<HTMLElement>('[data-focus^="entry:"]')?.dataset.focus;
  const focusKey = (key: string, fallback?: string) => {
    const elements = [...root.querySelectorAll<HTMLElement>("[data-focus]")];
    (elements.find((element) => element.dataset.focus === key) ?? elements.find((element) => element.dataset.focus === fallback))
      ?.focus({ preventScroll: true });
  };
  // A new state can move an entry to another group. The focus stays on it.
  createComputed(on(page.loaded, () => {
    const active = document.activeElement as HTMLElement | null;
    const key = active?.dataset.focus;
    if (!key) return;
    const fallback = titleKey(active);
    queueMicrotask(() => { if (document.activeElement === document.body) focusKey(key, fallback); });
  }, { defer: true }));

  const [draft, setDraft] = createSignal(page.filter().q);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const stopTyping = () => { clearTimeout(searchTimer); searchTimer = undefined; };
  onCleanup(stopTyping);
  const search = (value: string) => {
    setDraft(value);
    stopTyping();
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      page.navigate({ q: value }, { replace: true });
    }, SEARCH_DELAY_MS);
  };
  // Back and other history changes replace the text that still waits.
  createEffect(on(page.filter, ({ q }) => {
    stopTyping();
    setDraft(q);
  }, { defer: true }));
  /** A change of view or agent takes the text that still waits with it. */
  const navigate = (patch: { view?: AgentConversationsView; agent?: string }) => {
    stopTyping();
    page.navigate({ ...patch, q: draft() });
  };
  const clearFilters = () => {
    stopTyping();
    setDraft("");
    page.navigate({ agent: "", q: "" });
    root.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  };

  const agentName = (agentId: string) => page.meta()?.agents.find((agent) => agent.agentId === agentId)?.name
    ?? knownAgents()?.find((agent) => agent.id === agentId)?.name ?? agentId;
  const chosen = createMemo(() => {
    const agentId = page.filter().agent;
    if (!agentId) return;
    return { agentId, name: agentName(agentId), avatar: page.meta()?.agents.find((agent) => agent.agentId === agentId)?.avatar };
  });
  const agentAvatar = (agent: { agentId: string; avatar?: string }) =>
    <span class="agent-conversations-page-avatar" style={{ "--size": "18px" }} aria-hidden="true">
      <AgentAvatarFill agentId={agent.agentId} avatar={agent.avatar} />
    </span>;
  const agentItems = (): ActionMenuItem[] => [
    { label: "Any agent", icon: "user", checked: !page.filter().agent, onSelect: () => navigate({ agent: "" }) },
    ...(page.meta()?.agents ?? []).map((agent) => ({
      label: agent.name, suffix: agent.gateway ? <RemoteAgentMark gateway={agent.gateway} /> : undefined,
      leading: agentAvatar(agent), checked: page.filter().agent === agent.agentId,
      onSelect: () => navigate({ agent: agent.agentId }),
    })),
  ];

  const lead = () => {
    const counts = page.meta()?.counts;
    if (!counts) return;
    const { conversations, agents } = counts;
    if (!conversations) return "Nothing running";
    const running = `${conversations} ${conversations === 1 ? "conversation" : "conversations"} running`;
    return agents ? `${running} · ${agents} ${agents === 1 ? "agent" : "agents"} working` : running;
  };
  const off = () => capabilitiesReady() && !capabilitiesFailed() && !isExtensionEnabled("agentConversations");
  const featuresHref = () => !capabilities.multiUser ? "/settings/features"
    : isSuperadmin(capabilities.user?.role) ? "/settings/admin/features" : undefined;
  const filtered = () => !!(page.loaded()?.filter.agent || page.loaded()?.filter.q);
  const count = () => {
    const loaded = page.loaded();
    return loaded ? loaded.conversations.length + loaded.runs.length : 0;
  };

  return <div ref={root} class="agent-conversations-page">
    <div class="agent-conversations-page-column">
      <div class="agent-conversations-page-content">
        <PageHeader title="Agent Conversations" lead={lead()} />
        <div class="agent-conversations-page-toolbar">
          <SegmentedControl label="Show" value={page.filter().view} onChange={(view) => navigate({ view })}
            options={[{ value: "conversations", label: "Conversations" }, { value: "runs", label: "All runs" }]} />
          <ActionMenu label={`Agent: ${chosen()?.name ?? "Any agent"}`} class="agent-conversations-page-picker" selection
            menuClass="agent-conversations-page-picker-menu" items={agentItems()} trigger={<>
              <Show when={chosen()} keyed fallback={<Icon name="user" size={16} aria-hidden="true" />}>{agentAvatar}</Show>
              <span>{chosen()?.name ?? "Any agent"}</span>
              <Icon name="chevron-down" size={14} aria-hidden="true" />
            </>} />
          <SearchField label="Find a run" value={draft()} onInput={search} />
        </div>
        <For each={page.unanswered().map((reader) => reader.gateway)}>{(gateway) =>
          <p class="agent-conversations-page-note" role="alert">
            Couldn’t load conversations from {gateway}.{" "}
            <Button size="sm" onClick={() => void page.unanswered().find((reader) => reader.gateway === gateway)?.refresh()}>Retry</Button>
          </p>
        }</For>
        <Show when={off()}>
          <p class="agent-conversations-page-note agent-conversations-page-off">
            Agents can't ask each other right now.
            <Show when={featuresHref()}>{(href) => <> <A href={href()}>Turn it on in Features</A></>}</Show>
          </p>
        </Show>
        <Show when={page.loaded()} fallback={
          <Show when={page.failed()} fallback={<p class="agent-conversations-page-note" role="status">Loading…</p>}>
            <p class="agent-conversations-page-note" role="alert">
              Couldn’t load agent conversations. <Button size="sm" onClick={() => void page.refresh()}>Retry</Button>
            </p>
          </Show>
        }>
          {(loaded) => <>
            <Show when={!filtered() || count() || !page.settled()} fallback={
              <div class="agent-conversations-page-empty">
                <p><b>No runs match.</b> Try another word or agent.</p>
                <button type="button" class="agent-conversations-page-clear" onClick={clearFilters}>Clear filters</button>
              </div>
            }>
              <Show when={loaded().filter.view === "runs"} fallback={
                <ConversationList conversations={loaded().conversations} more={!!loaded().more} filtered={filtered()}
                  settled={page.settled()}
                  userName={page.meta()?.user?.name} now={now()} />
              }>
                <Show when={loaded().runs.length || !page.settled()} fallback={
                  <div class="agent-conversations-page-empty">
                    <p><b>No runs yet.</b> When one agent asks another, the run shows up here.</p>
                  </div>
                }>
                  <RunTable runs={loaded().runs} now={now()} />
                </Show>
              </Show>
            </Show>
            <Show when={loaded().more}>
              <div class="agent-conversations-page-more">
                <Button size="md" disabled={page.moreState() === "loading" || !page.pageable()} onClick={() => void page.loadMore()}>Load more</Button>
                <Show when={page.moreState() === "failed"}><p role="alert">Couldn’t load more. Try again.</p></Show>
              </div>
            </Show>
          </>}
        </Show>
      </div>
    </div>
  </div>;
}
