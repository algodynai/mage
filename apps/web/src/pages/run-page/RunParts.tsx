import { A, useNavigate } from "@solidjs/router";
import { createEffect, createResource, For, on, Show, type JSX } from "solid-js";
import { fetchAgent } from "../../api/agents";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { PageToolbar } from "../../components/PageToolbar";
import { RemoteAgentMark } from "../../components/RemoteAgentMark";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Icon } from "../../components/ui/Icon";
import { Notice } from "../../components/ui/Notice";
import { Tooltip } from "../../components/ui/Tooltip";
import { goBack } from "../../lib/in-app-history";
import { runStatusIcons, runStatusWords, type RunNotice, type RunStatus } from "./run-status";
import chatViewStyles from "../../components/chat/ChatView.css?inline";
import "./RunPage.css";

/** The agent of the page, for the top bar and for the copy that names it. The URL id stands in until it loads. */
export function createRunAgent(agentId: () => string) {
  const [agent] = createResource(agentId, (id) => fetchAgent(id).catch(() => undefined));
  return { agent: () => (agent.state === "ready" ? agent() : undefined), name: () => agent.state === "ready" ? agent()?.name ?? agentId() : agentId() };
}

/** Top bar: back, and the agent's avatar, name and role, drawn like the chat's. */
export function RunToolbar(props: { agentId: string; agent: ReturnType<typeof createRunAgent> }) {
  const navigate = useNavigate();
  const subtitle = () => props.agent.agent()?.role?.trim() || props.agent.agent()?.description;
  return <PageToolbar>
    <div class="chat-toolbar">
      <Tooltip label="Back" placement="bottom">
        <button type="button" class="chat-toolbar-button" aria-label="Back"
          onClick={() => goBack(navigate, `/chat/${encodeURIComponent(props.agentId)}`)}>
          <Icon name="arrow-left" />
        </button>
      </Tooltip>
      <div class="agent-info">
        <div class="agent-avatar-wrap">
          <div class="agent-avatar">
            <AgentAvatarFill avatar={props.agent.agent()?.avatar} agentId={props.agentId} class="avatar-img" emojiClass="avatar-emoji"
              label={props.agent.agent()?.avatar ? props.agent.agent()?.name : undefined} />
          </div>
        </div>
        <div class="agent-info-text">
          <div class="agent-identity" role="group" aria-label={props.agent.agent()?.name}>
            <span class="agent-name" title={subtitle() || undefined}>{props.agent.name()}</span>
            <RemoteAgentMark gateway={props.agent.agent()?.gateway} />
          </div>
          <Show when={!props.agent.agent()?.gateway && subtitle()}>
            {(text) => <span class="agent-description-inline">{text()}</span>}
          </Show>
        </div>
      </div>
    </div>
  </PageToolbar>;
}

export type Crumb = { label: string; href: string; tip?: string };

export function RunCrumbs(props: { items: Crumb[] }) {
  return <nav class="run-crumb" aria-label="Breadcrumb">
    <For each={props.items}>{(crumb, index) => <>
      <Show when={index() > 0}><Icon name="chevron-right" aria-hidden="true" /></Show>
      <Show when={crumb.tip} fallback={<A href={crumb.href}>{crumb.label}</A>}>
        {(tip) => <Tooltip label={tip()} placement="bottom"><A href={crumb.href}>{crumb.label}</A></Tooltip>}
      </Show>
    </>}</For>
  </nav>;
}

export function RunStatusWord(props: { status: RunStatus }) {
  return <span class="run-status" data-status={props.status}>
    <Show when={props.status !== "running"} fallback={<i class="run-pulse" aria-hidden="true" />}>
      <Icon name={runStatusIcons[props.status as Exclude<RunStatus, "running">]} aria-hidden="true" />
    </Show>
    {runStatusWords[props.status]}
  </span>;
}

export function RunNoticeView(props: { notice: RunNotice }) {
  const lines = () => {
    const [first, ...rest] = props.notice.text.split("\n");
    return { first, rest: rest.join("\n") };
  };
  return <Notice tone={props.notice.tone} icon={props.notice.icon} role={props.notice.role}>
    <Show when={props.notice.boldFirstLine} fallback={props.notice.text}>
      <b>{lines().first}</b>{lines().rest ? "\n" + lines().rest : ""}
    </Show>
  </Notice>;
}

export type Fact = { id: string; title: string; label?: string; body: string; open: boolean };

/** Collapsible rows: what the check script printed, and the prompt. */
export function RunFacts(props: { facts: Fact[] }) {
  return <div class="run-facts">
    <For each={props.facts.map((fact) => fact.id)}>{(id) => {
      const fact = () => props.facts.find((row) => row.id === id);
      return <details class="run-fact" open={fact()?.open}>
        <summary><Icon name="chevron-right" aria-hidden="true" />{fact()?.title}<Show when={fact()?.label}><span class="run-fact-label">{fact()?.label}</span></Show></summary>
        <pre>{fact()?.body}</pre>
      </details>;
    }}</For>
  </div>;
}

export function RunLoading() {
  return <div class="run-state" role="status"><span class="run-spinner" aria-hidden="true" />Loading run…</div>;
}

export function RunUnavailable(props: { children: JSX.Element; historyHref?: string }) {
  const navigate = useNavigate();
  return <EmptyState icon="search-x" title="This run isn’t available"
    action={props.historyHref === undefined ? undefined : { label: "Run history", icon: "arrow-left", onClick: () => navigate(props.historyHref!) }}>
    {props.children}
  </EmptyState>;
}

export function RunLoadError(props: { agentName: string; onRetry: () => void }) {
  return <EmptyState icon="cloud-off" title="Couldn’t load this run" action={{ label: "Try again", icon: "rotate-cw", onClick: props.onRetry }}>
    Check that {props.agentName}’s gateway is online, then try again.
  </EmptyState>;
}

export type RunScrollPhase = "before" | "after";

/** A poll follows the bottom only if the reader was already there before the content changed. */
export function RunShell(props: { agentId: string; agent: ReturnType<typeof createRunAgent>; scrollPhase: () => RunScrollPhase | undefined; children: JSX.Element }) {
  let scroller!: HTMLElement;
  let followBottom = false;
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 64;
  createEffect(on(props.scrollPhase, (phase) => {
    if (phase === "before") followBottom = atBottom();
    if (phase === "after") queueMicrotask(() => { if (followBottom) scroller.scrollTop = scroller.scrollHeight; });
  }, { defer: true }));
  return <>
    <style>{chatViewStyles}</style>
    <RunToolbar agentId={props.agentId} agent={props.agent} />
    <main class="run-page" ref={scroller} onScroll={() => {
      followBottom = atBottom();
    }}>
      <div class="run-page-in">{props.children}</div>
    </main>
  </>;
}

export function RunMore(props: { label: string; onClick: () => void }) {
  return <div class="run-more"><Button size="sm" onClick={props.onClick}>{props.label}</Button></div>;
}
