import { createCanCreateAgent } from "../lib/can-create-agent";
import { setupRepairHref } from "../desktop-setup/repair";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, onCleanup } from "solid-js";
import { RemoteAgentMark } from "../components/RemoteAgentMark";
import { A, useNavigate } from "@solidjs/router";
import type { Agent } from "../api/types";
import { startNewChat } from "../api/chat";
import { capabilities } from "../lib/capabilities";
import { subscribeToRealtime } from "../api/realtime-client";
import { saveMainAgentPreference } from "../api/main-agent";
import { createCachedRead } from "../lib/cached-read";
import { agentsQuery, mainAgentQuery } from "../lib/page-reads";
import { showToast } from "../lib/toast";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState } from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { Skeleton } from "../components/ui/Skeleton";
import { Tooltip } from "../components/ui/Tooltip";
import { ScheduleAlertDot } from "../components/ScheduleAlertDot";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import "./AgentCatalog.css";

export function AgentCatalog() {
  const mainAgent = createCachedRead(mainAgentQuery);
  const [savingMain, setSavingMain] = createSignal<string | null>(null);
  const navigate = useNavigate();
  const [pendingMain, setPendingMain] = createSignal<{ agentId: string; name: string } | null>(null);
  const [mainAgentError, setMainAgentError] = createSignal("");
  const canCreate = createCanCreateAgent();
  const agents = createCachedRead(agentsQuery);
  // The main agent is the first row, so the first list waits a moment for that answer.
  const [waited, setWaited] = createSignal(!!agents.data());
  const waiting = setTimeout(() => setWaited(true), 400);
  onCleanup(() => clearTimeout(waiting));
  const loadedAgents = () => waited() || mainAgent.data() || mainAgent.error() ? agents.data() : undefined;
  createEffect(() => {
    if (typeof window === "undefined") return;
    const unsubscribe = subscribeToRealtime({ interests: [{ type: "project" }], onEvent: (event) => { if (event.type === "agent_changed" && event.projectId === "membership") void agents.refetch(); } });
    onCleanup(unsubscribe);
  });
  const isMainCard = (agentId: string) => mainAgent.data()?.accessible === true && mainAgent.data()?.mainAgentId === agentId;
  // Set when the rows showed before the answer about the main agent. A row must not move under the pointer after that.
  const [picked, setPicked] = createSignal(false);
  const orderFixed = createMemo((fixed: boolean) => !picked() && (fixed || (!!loadedAgents() && !mainAgent.data())), false);
  // Main agent first; Array.sort is stable so the rest keep their order.
  const sortedAgents = createMemo(() => {
    const list = loadedAgents() ?? [];
    return orderFixed() ? list : [...list].sort((a, b) => Number(isMainCard(b.id)) - Number(isMainCard(a.id)));
  });
  const makeMainAgent = async (agentId: string, name: string) => {
    if (savingMain()) return;
    setSavingMain(agentId);
    setMainAgentError("");
    try {
      const saved = await saveMainAgentPreference({ mainAgentId: agentId });
      mainAgent.mutate(() => saved);
      setPicked(true);
      showToast(`${name} is your main agent`, "success");
      setPendingMain(null);
    } catch (error) {
      setMainAgentError(error instanceof Error ? error.message : "Could not save your main agent. Try again.");
    } finally {
      setSavingMain(null);
    }
  };

  // Exactly one of: skeleton, error notice, empty variant, rows. A failed refresh keeps the rows, with a notice above them. An empty list waits for the create check so no wrong variant flashes.
  const view = () => {
    const list = loadedAgents();
    if (list === undefined) return agents.error() ? "error" : "loading";
    if (list.length > 0) return "rows";
    return canCreate() === undefined ? "loading" : "empty";
  };
  const showNewAgent = () => canCreate() === true && loadedAgents()?.length !== 0;

  return (
    <div class="agent-catalog"><div class="agent-catalog-page">
      <PageHeader
        title="Agents"
        lead="Pick an agent to start a new chat with it."
        actions={<Show when={showNewAgent()}>
          <Button variant="primary" size="md" icon="plus" onClick={() => navigate("/agents/new")}>New agent</Button>
        </Show>}
      />
      <Show when={pendingMain()}>{(pending) => (
        <ConfirmDialog
          sheet
          title={`Make ${pending().name} your main agent?`}
          description={`Home opens a fresh chat with ${pending().name}. Every agent stays available.`}
          confirmLabel="Make main agent"
          error={mainAgentError()}
          onConfirm={() => makeMainAgent(pending().agentId, pending().name)}
          onCancel={() => { setPendingMain(null); setMainAgentError(""); }}
        />
      )}</Show>

      <Show when={agents.error()}>
        <Notice onAction={() => void agents.refetch()}>Couldn’t load your agents.</Notice>
      </Show>
      <Switch>
        <Match when={view() === "loading"}>
          <Skeleton avatar rows={6} label="Loading agents" class="catalog-skeleton" />
        </Match>
        <Match when={view() === "empty"}>
          <EmptyAgents canCreate={canCreate() === true} />
        </Match>
        <Match when={view() === "rows"}>
          <ul class="catalog-rows">
            <For each={sortedAgents()}>
              {(agent) => (
                <AgentRow
                  agent={agent}
                  main={isMainCard(agent.id)}
                  onMakeMain={() => { setMainAgentError(""); setPendingMain({ agentId: agent.id, name: agent.name }); }}
                />
              )}
            </For>
          </ul>
        </Match>
      </Switch>
    </div></div>
  );
}

/** One agent: the name is the row's one link and its hit area covers the row; the star stays above it. */
function AgentRow(props: { agent: Agent; main: boolean; onMakeMain: () => void }) {
  const agent = () => props.agent;
  return (
    <li class="catalog-row">
      <A href={`/chat/${agent().id}`} class="catalog-link" aria-label={`Chat with ${agent().name}`} onClick={() => startNewChat(agent().id)}>
        <span class="catalog-avatar">
          <AgentAvatarFill avatar={agent().avatar} agentId={agent().id} class="avatar-img" emojiClass="avatar-emoji" label={agent().name} />
        </span>
        <span class="catalog-name">
          <span class="catalog-name-text">{agent().name}</span>
          <RemoteAgentMark gateway={agent().gateway} />
          <Show when={agent().sdk !== "pi" && agent().runtimeName}>
            {(name) => <span class="catalog-runtime" title={`Runs on ${name()}`}>{name()}</span>}
          </Show>
          <ScheduleAlertDot agentId={agent().id} gateway={agent().gateway} />
        </span>
        <Show when={agent().role?.trim() || agent().description}>
          {(subtitle) => <span class="catalog-role">{subtitle()}</span>}
        </Show>
      </A>
      <Show when={!agent().gateway}>
        <div class="catalog-end">
          <Show
            when={props.main}
            fallback={<Tooltip label="Make main agent">
              <button type="button" class="catalog-star" aria-pressed="false" aria-label={`Make ${agent().name} your main agent`} onClick={props.onMakeMain}>
                <Icon name="star" aria-hidden="true" />
              </button>
            </Tooltip>}
          >
            <Tooltip label="Main agent" detail={`Home opens a chat with ${agent().name}`}>
              {/* aria-disabled keeps the tooltip, which a disabled button would not show. */}
              <button type="button" class="catalog-star is-main" aria-pressed="true" aria-disabled="true" aria-label={`${agent().name} is your main agent`}>
                <Icon name="star" fill="currentColor" aria-hidden="true" />
              </button>
            </Tooltip>
          </Show>
        </div>
      </Show>
    </li>
  );
}

/** First match wins: desktop setup, then can create, then multi-user without create, then single-user without create. */
function EmptyAgents(props: { canCreate: boolean }) {
  const navigate = useNavigate();
  return (
    <Switch>
      <Match when={capabilities.desktopSetup && !capabilities.multiUser}>
        <EmptyState icon="contact" title="Create your first agent" action={{ label: "Create agent", icon: "plus", solid: true, onClick: () => navigate(setupRepairHref("agent", "/agents")) }}>
          Give it a name and a job. You can chat with it right after.
        </EmptyState>
      </Match>
      <Match when={props.canCreate}>
        <EmptyState icon="contact" title="No agents yet" action={{ label: "New agent", icon: "plus", solid: true, onClick: () => navigate("/agents/new") }}>
          Create one to start chatting.
        </EmptyState>
      </Match>
      <Match when={capabilities.multiUser}>
        <EmptyState icon="contact" title="No agents for you yet">
          An admin can share an agent with you or add it to one of your teams.
        </EmptyState>
      </Match>
      <Match when={true}>
        <EmptyState icon="contact" title="No agents yet" />
      </Match>
    </Switch>
  );
}
