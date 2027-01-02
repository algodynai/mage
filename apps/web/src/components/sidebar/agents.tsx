/* The agents as items of the sidebar. */
import { useBeforeLeave, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createResource, createSignal, getOwner, on, onCleanup, runWithOwner, Show, type JSX } from "solid-js";
import { fetchAgentFocus, knownAgentFocus } from "../../api/agent-focus";
import { deleteAgent } from "../../api/agents";
import { fetchMainAgentPreference } from "../../api/main-agent";
import { agentActivity, agentExitPhase, finishedAgentTurns, mainWorking } from "../../lib/agent-activity";
import { agentsChanged, knownAgents, loadAgents, setKnownAgents } from "../../lib/agent-list";
import { createCanCreateAgent } from "../../lib/can-create-agent";
import { prefetchChat } from "../../lib/chat-prefetch";
import { findThreadItem } from "../../lib/extension-items";
import { threadsInSidebar } from "../../lib/thread-items";
import { agentUnread, mainChatUnread, type Screen } from "../../lib/unread";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { Button, ButtonLink } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import type { SidebarItem, SidebarSourceFactory } from "./items";
import { newThreadAction, useNewThread } from "./new-thread";
import { clickOwner } from "../chat/thread-actions";

const prefix = "agent/";

function SidebarEmptyRow(props: { icon?: IconName; role?: "alert"; text: string; children?: JSX.Element }) {
  return (
    <div class="sidebar-empty" role={props.role}>
      <p>
        <Show when={props.icon}>{(name) => <Icon name={name()} aria-hidden="true" />}</Show>
        {props.text}
      </p>
      {props.children}
    </div>
  );
}

type AgentDeletion = { id: string; phase: "confirm" | "deleting" | "leaving" | "failed"; message?: string };

export function agentSource(props: {
  selectedId?: string;
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  onSelect?: () => void;
  /** Act as with "Show threads as tabs" off. */
  tabsOff?: boolean;
  /** Only the sidebar says when a run ends. */
  announceFinish?: (text: string) => void;
}): SidebarSourceFactory {
  return (host) => {
  const navigate = useNavigate();
  const newThread = useNewThread(props.onSelect);
  const canCreateAgent = createCanCreateAgent();
  // The row shows as selected from the click on, before the page is ready to change.
  const [opening, setOpening] = createSignal<string>();
  let focusLookup: symbol | undefined;
  const cancelOpening = () => {
    focusLookup = undefined;
    setOpening(undefined);
  };
  useBeforeLeave(cancelOpening);
  onCleanup(cancelOpening);

  let dwell: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(dwell));
  /** The pointer or the focus is on a row: read what a click on it needs. */
  function prefetchAgent(id: string) {
    clearTimeout(dwell);
    const agent = agentList().find((item) => item.id === id);
    const apart = threadsInSidebar(agent?.gateway);
    if (id === props.selectedId && !(apart && props.screen.thread)) return;
    if (apart) return prefetchChat(id, undefined);
    const linked = !!agent?.gateway;
    const thread = linked ? undefined : knownAgentFocus(id);
    if (thread !== undefined) prefetchChat(id, thread ?? undefined);
    else void fetchAgentFocus(id).then((found) => prefetchChat(id, found ?? undefined), () => undefined);
  }

  function openAgent(event: MouseEvent, id: string, linked?: { name: string; gateway?: string }) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    cancelOpening();
    if (id === props.selectedId) {
      props.onSelect?.();
      return;
    }

    event.preventDefault();
    const deadline = Date.now() + 2_000;
    const go = (thread: string | null) => {
      const query = thread ? "?" + new URLSearchParams({ thread }) : "";
      // Give Main a brief detail attempt even if focus used the whole deadline.
      const state = !thread && linked
        ? { linkedMain: { id, name: linked.name, deadline: Math.max(deadline, Date.now() + 100), gateway: linked.gateway } }
        : undefined;
      navigate(`/chat/${encodeURIComponent(id)}${query}`, { state });
      props.onSelect?.();
    };
    // With its threads in the sidebar, the row opens Main.
    if (props.tabsOff || threadsInSidebar(linked?.gateway)) return go(null);
    // The activity of a linked agent can be a minute old, so its gateway must answer. The pointer already asked it.
    const known = linked ? undefined : knownAgentFocus(id);
    if (known !== undefined) {
      go(known);
      return;
    }
    const lookup = focusLookup = Symbol();
    setOpening(id);
    void fetchAgentFocus(id).catch(() => null).then((thread) => {
      if (focusLookup !== lookup) return;
      go(thread);
      cancelOpening();
    });
  }

  const [agentsLoaded, setAgentsLoaded] = createSignal(knownAgents() !== undefined);
  const [agentsLoadFailed, setAgentsLoadFailed] = createSignal(false);
  /** For each read under way, the agents that were deleted since it started. Its answer can still have them. */
  const reads = new Set<Set<string>>();
  const [agents, { refetch, mutate }] = createResource(async () => {
    const deleted = new Set<string>();
    reads.add(deleted);
    try {
      const items = (await loadAgents()).filter((agent) => !deleted.has(agent.id));
      setAgentsLoaded(true);
      setAgentsLoadFailed(false);
      return items;
    } catch { /* Show the read failure and retry on focus. */ } finally {
      reads.delete(deleted);
    }
    setAgentsLoadFailed(true);
    return [];
  }, { initialValue: knownAgents() ?? [] });
  // `latest`: a read of the pending resource would replace the whole app with its loading fallback.
  const agentList = () => agents.latest;
  const rowAgents = () => agentList().filter((agent) => !agent.hiddenFromSidebar);
  createEffect(on(finishedAgentTurns, (finished) => {
    if (!props.announceFinish || !finished.length) return;
    const names = new Map(agentList().map(({ id, name }) => [id, name]));
    props.announceFinish(finished.map((id) =>
      (names.get(id) ?? id) + " finished." + (agentUnread(id, props.screen) ? " New message." : "")
    ).join(" "));
  }, { defer: true }));

  const [mainAgent, { refetch: refreshMainAgent }] = createResource(
    () => agentList().some((agent) => agent.canDelete && !agent.gateway),
    () => fetchMainAgentPreference().catch(() => null),
    { initialValue: null },
  );
  const [deletion, setDeletion] = createSignal<AgentDeletion>();
  const deletionBusy = () => deletion()?.phase === "deleting" || deletion()?.phase === "leaving";
  const confirming = (id: string) => deletion()?.id === id && deletion()?.phase !== "failed";
  const agentsById = createMemo(() => new Map(agentList().map((agent) => [agent.id, agent])));

  const refreshAgents = () => { if (!deletionBusy()) void refetch(); };
  const onAgentsChanged = () => {
    agentsChanged();
    refreshAgents();
  };
  const onMainAgentChanged = () => { void refreshMainAgent(); };
  const onFocus = () => { refreshAgents(); onMainAgentChanged(); };
  window.addEventListener("focus", onFocus);
  window.addEventListener("chat-projects-changed", onAgentsChanged);
  window.addEventListener("main-agent-changed", onMainAgentChanged);
  const onAgentDeleted = (event: Event) => {
    const id = (event as CustomEvent<string>).detail;
    for (const deleted of reads) deleted.add(id);
    mutate((items) => items.filter((agent) => agent.id !== id));
  };
  window.addEventListener("agent-deleted", onAgentDeleted);
  onCleanup(() => {
    window.removeEventListener("agent-deleted", onAgentDeleted);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("chat-projects-changed", onAgentsChanged);
    window.removeEventListener("main-agent-changed", onMainAgentChanged);
  });

  function cancelDelete(id: string) {
    if (deletionBusy()) return;
    setDeletion(undefined);
    host.focus(prefix + id);
  }

  function startDelete(id: string) {
    if (deletionBusy()) return;
    host.dismissMenu();
    setDeletion({ id, phase: "confirm" });
  }

  async function confirmDelete(id: string) {
    if (!confirming(id) || deletionBusy() || host.saving()) return;
    const name = agentsById().get(id)?.name ?? id;
    setDeletion({ id, phase: "deleting" });
    host.lock(true);
    try {
      await deleteAgent(id);
    } catch (error) {
      host.lock(false);
      setDeletion({ id, phase: "failed", message: error instanceof Error && error.name !== "TimeoutError" ? error.message : undefined });
      return;
    }
    setDeletion({ id, phase: "leaving" });
    host.leave(prefix + id, (key) => key.startsWith(prefix), (neighbour) => {
    mutate((items) => items.filter((agent) => agent.id !== id));
    setKnownAgents(agentList());
    host.forget(prefix + id);
    setDeletion(undefined);
    host.lock(false);
    host.announce(`${name} deleted.`);
    // A group page holds its own agent list.
    window.dispatchEvent(new CustomEvent("agent-deleted", { detail: id }));
    if (props.selectedId === id) navigate(neighbour ? `/chat/${encodeURIComponent(neighbour.slice(prefix.length))}` : "/agents");
    if (neighbour) host.focus(neighbour);
    host.refresh();
    });
  }

  function renderConfirmation(id: string) {
    const agent = () => agentsById().get(id);
    const question = () => `Delete ${agent()?.name ?? id}?`;
    return (
      <div class="durable-agent-confirm" role="group" aria-label={question()} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          cancelDelete(id);
        }
      }}>
        <div class="durable-agent-confirm-copy">
          <span class="session-avatar"><AgentAvatarFill avatar={agent()?.avatar} agentId={id} draggable={false} /></span>
          <div>
            <strong>{question()}</strong>
            <p><Show when={agent()?.gateway} fallback={agentActivity(id)?.running
              ? "It stops working, then moves to the agent trash with its chats and memory."
              : "It moves to the agent trash, with its chats, threads and memory."}>
              {(host) => <>It moves to <span>{host()}'s</span> agent trash, with its chats and memory.</>}
            </Show></p>
          </div>
        </div>
        <div class="durable-agent-confirm-actions">
          <button type="button" disabled={deletionBusy()} onClick={() => cancelDelete(id)}>Cancel</button>
          <button type="button" class="durable-agent-confirm-delete" aria-label="Delete"
            aria-busy={deletionBusy()} disabled={deletionBusy() || host.saving()}
            onClick={() => void confirmDelete(id)}
            ref={(button) => queueMicrotask(() => { if (button.isConnected) button.focus(); })}>
            <Show when={deletionBusy()} fallback="Delete">
              <span class="durable-agent-delete-spinner" role="img" aria-label="Deleting" />
            </Show>
          </button>
        </div>
      </div>
    );
  }

  function renderDeleteError(id: string) {
    return (
      <div class="durable-agent-delete-error" role="alert">
        <Icon name="circle-exclamation-point" aria-hidden="true" />
        <span>Couldn't delete.{deletion()?.message ? ` ${deletion()?.message}` : ""}</span>
        <button type="button" onClick={() => startDelete(id)}
          ref={(button) => queueMicrotask(() => { if (button.isConnected) button.focus(); })}>Try again</button>
      </div>
    );
  }


  const owner = getOwner();
  const items = new Map<string, SidebarItem>();

  function agentItem(id: string): SidebarItem {
    // A deleted agent keeps its last data until its row is gone.
    const agent = createMemo((last: ReturnType<typeof agentList>[number] | undefined) => agentsById().get(id) ?? last);
    const name = () => agent()?.name ?? id;
    const gateway = () => agent()?.gateway;
    const protectedMain = () => !gateway() && mainAgent.latest?.mainAgentId === id;
    const entry = () => agentActivity(id);
    const timestamp = () => (apart() ? entry()?.mainMessageAt : entry()?.lastMessageAt ?? entry()?.lastResponseAt) ?? 0;
    const exit = () => agentExitPhase(id);
    // With the threads in the sidebar, the row is about Main only.
    const apart = () => threadsInSidebar(gateway(), props.tabsOff);
    const closing = () => exit()?.closing === true && !(apart() && exit()?.thread);
    const active = () => apart() ? mainWorking(entry()) : !!entry()?.running;
    const working = () => active() || closing();
    const thread = () => apart() ? undefined : closing() ? exit()?.thread : entry()?.workingThread;
    const news = () => (apart() ? mainChatUnread : agentUnread)(id, props.screen);
    // While the spinner fades, the dot stays as before the end of the run.
    const unread = createMemo((held: boolean) => closing() ? held : news(), false);
    const subtitle = createMemo((): { text?: string; where?: string; who?: string; tail?: string } => {
      if (working()) return thread() ? { text: "Working in ", where: thread() } : { text: "Working…" };
      const activity = entry();
      if (!apart() && activity?.threadReply) return { where: activity.threadReply.thread + ":", tail: " " + activity.threadReply.text };
      if (activity?.excerpt) return activity.ownExcerpt ? { who: "You:", tail: " " + activity.excerpt } : { text: activity.excerpt };
      return { text: agent()?.role?.trim() || agent()?.description || "" };
    });
    const avatar = () => <AgentAvatarFill avatar={agent()?.avatar} agentId={id} draggable={false} state={active() ? "working" : "idle"} />;
    const time = () => timestamp() ? props.relativeTime(timestamp(), props.now) : "";
    return {
      key: prefix + id,
      face: { avatar },
      href: `/chat/${encodeURIComponent(id)}`,
      get name() { return name(); },
      get gateway() { return gateway(); },
      get palette() { return { at: timestamp() || undefined, main: true }; },
      get about() { return agent()?.role?.trim() || "Agent"; },
      get preview() {
        const activity = entry();
        if (!activity) return undefined;
        if (!apart() && activity.threadReply) return `${activity.threadReply.thread}: ${activity.threadReply.text}`;
        if (activity.excerpt) return (activity.ownExcerpt ? "You: " : "") + activity.excerpt;
        return "No messages yet";
      },
      get unread() { return unread(); },
      get news() { return news(); },
      get working() { return working(); },
      get selected() {
        const { agentId, thread } = props.screen;
        // A thread with a row of its own takes the selection from the row of its agent.
        if (agentId === id && (apart() ? thread : findThreadItem(id, thread))) return false;
        return (opening() ?? props.selectedId) === id;
      },
      get phase() { return closing() ? "closing" as const : exit()?.closing === false ? "released" as const : undefined; },
      get time() { return timestamp() ? { at: timestamp(), label: time() } : undefined; },
      get status() {
        return (active() ? (thread() ? `, Working in ${thread()}` : ", Working") : "") + (unread() ? ", New messages" : "") || undefined;
      },
      get tooltip() {
        return [name(), [subtitle().text, subtitle().where, subtitle().tail].filter(Boolean).join(" "), time()].filter(Boolean).join(" · ");
      },
      line: () => (<>
        {subtitle().text}
        <Show when={subtitle().where}>{(where) => <span class="durable-agent-where">{where()}</span>}</Show>
        <Show when={subtitle().who}>{(who) => <span class="durable-agent-who">{who()}</span>}</Show>
        {subtitle().tail}
      </>),
      get first() {
        return apart() && agent()?.durable
          ? newThreadAction(() => newThread({ agentId: id, gateway: gateway() })) : undefined;
      },
      get actions() {
        if (!agent()?.canDelete) return undefined;
        return [{
          label: "Delete agent…", icon: "trash" as const, danger: true,
          disabled: protectedMain() || deletionBusy() || host.saving(),
          note: protectedMain() ? `${name()} is your main agent. Choose another main agent first.` : undefined,
          run: () => startDelete(id),
        }];
      },
      get replacement() { return confirming(id) ? () => renderConfirmation(id) : undefined; },
      get footnote() {
        return deletion()?.id === id && deletion()?.phase === "failed" ? () => renderDeleteError(id) : undefined;
      },
      onClick: (event) => {
        if (confirming(id)) return event.preventDefault();
        if (apart()) clickOwner(event, id);
        openAgent(event, id, gateway() ? { name: name(), gateway: gateway() } : undefined);
      },
      onIntent: (now) => {
        clearTimeout(dwell);
        if (now) prefetchAgent(id);
        else dwell = setTimeout(() => prefetchAgent(id), 50);
      },
      onIntentEnd: () => clearTimeout(dwell),
    };
  }

  return {
    keys: () => rowAgents().map((agent) => prefix + agent.id),
    item: (key) => {
      if (!key.startsWith(prefix)) return;
      const known = items.get(key);
      if (known) return known;
      const id = key.slice(prefix.length);
      if (!rowAgents().some((agent) => agent.id === id)) return;
      // The item outlives the reader that asked for it first.
      const item = runWithOwner(owner, () => agentItem(id))!;
      items.set(key, item);
      return item;
    },
    loaded: () => agentsLoaded() || agentsLoadFailed(),
    entries: (group) => canCreateAgent() ? [{ label: "New agent", icon: "bot", order: 1,
      href: "/agents/new" + (group ? "?group=" + encodeURIComponent(group) : "") }] : [],
    notice: (group) => (<>
      <Show when={agentsLoadFailed()}>
        <SidebarEmptyRow role="alert" icon="cloud-off" text="Couldn’t load your agents.">
          <Button size="sm" icon="rotate-cw" onClick={refreshAgents}>Try again</Button>
        </SidebarEmptyRow>
      </Show>
      <Show when={!group && !agentsLoadFailed() && agentsLoaded() && agentList().length === 0}>
        <SidebarEmptyRow text="No agents yet. An agent has its own memory, tools and chat.">
          <Show when={canCreateAgent()}>
            <ButtonLink size="sm" icon="plus" href="/agents/new">New agent</ButtonLink>
          </Show>
        </SidebarEmptyRow>
      </Show>
    </>),
  };
  };
}
