import { A } from "@solidjs/router";
import { createEffect, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import type { AgentRun } from "@mage/shared/types";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { AgentRunStatus, agentRunRow } from "./agent-run-status";
import type { AgentConversations } from "./agent-conversations";
import { agentRunDay } from "./agent-run-time";
import { firstLine } from "./subagent-gist";
import "./AgentConversations.css";

export function agentConversationsHint(state: Pick<AgentConversations, "workingCount" | "todayCount">): string {
  const working = state.workingCount();
  return `${working ? `${working} working` : "Nothing running"} · ${state.todayCount()} today`;
}

export function AgentConversationsPanel(props: {
  state: AgentConversations;
  agentName: string;
  /** Where the user changes the hop limit. Absent for a user who can't change it. */
  hopSettingsHref?: string;
  /** All runs of the agent on the Agent Conversations page. Absent when that page does not hold them. */
  runsHref?: string;
}) {
  let root!: HTMLDivElement;
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.state.workingCount()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const asked = () => props.state.listed().filter((run) => run.callerAgentId === props.state.agentId);
  const askedOf = () => props.state.listed().filter((run) => run.agentId === props.state.agentId);
  onMount(() => {
    const body = root.closest<HTMLElement>(".panel-surface-body");
    // Read it now: a run that opens at once from the chat sets the next value before the microtask.
    const returnTo = props.state.list.returnTo;
    props.state.list.returnTo = undefined;
    queueMicrotask(() => {
      if (body) body.scrollTop = props.state.list.scrollTop;
      if (!returnTo) return;
      // The list leaves out an older run. Focus stays in the panel, so that Escape still closes it.
      (agentRunRow(root, returnTo) ?? root.closest(".panel-surface")?.querySelector<HTMLElement>("[aria-label='Close panel']"))
        ?.focus({ preventScroll: true });
    });
    const remember = () => { props.state.list.scrollTop = body!.scrollTop; };
    body?.addEventListener("scroll", remember);
    onCleanup(() => body?.removeEventListener("scroll", remember));
  });

  const Section = (section: { title: string; runs: AgentRun[]; direction: "To" | "From" }) =>
    <Show when={section.runs.length}>
      <section class="agent-conversations-section">
        <h3>{section.title} <span>{section.runs.length} this week</span></h3>
        <ul role="list">
          <Index each={section.runs}>{(run) => {
            const other = () => section.direction === "To"
              ? { id: run().agentId, name: run().name, avatar: run().avatar }
              : { id: run().callerAgentId, name: run().callerName, avatar: run().callerAvatar };
            return <li>
              <button type="button" class="agent-conversations-row" data-run-id={run().id} onClick={() => props.state.push(run())}>
                <span class="agent-conversations-avatar" aria-hidden="true"><AgentAvatarFill agentId={other().id} avatar={other().avatar} /></span>
                <span class="agent-conversations-lines">
                  <span class="agent-conversations-who"><em>{section.direction}</em> <b>{other().name}</b> <em>· {run().origin.title ?? firstLine(run().origin.request)}</em></span>
                  <span class="agent-conversations-task">{run().task}</span>
                </span>
                <span class="agent-conversations-state">
                  <AgentRunStatus run={run()} now={now()} />
                  <span class="agent-conversations-day">{agentRunDay(run().startedAt)}</span>
                </span>
              </button>
            </li>;
          }}</Index>
        </ul>
      </section>
    </Show>;

  return <div ref={root} class="agent-conversations">
    <Show when={props.state.loaded()} fallback={
      <Show when={props.state.failed()} fallback={<p class="agent-conversations-note" role="status">Loading…</p>}>
        <p class="agent-conversations-note" role="alert">Couldn’t load agent conversations. <Button size="sm" variant="ghost" onClick={() => void props.state.refresh()}>Retry</Button></p>
      </Show>
    }>
      <Show when={props.state.listed().length} fallback={<p class="agent-conversations-note">
        No agent conversations this week. When {props.agentName} asks another agent, or another agent asks {props.agentName}, you see it here.
      </p>}>
        <Section title={`${props.agentName} asked`} runs={asked()} direction="To" />
        <Section title={`Asked of ${props.agentName}`} runs={askedOf()} direction="From" />
      </Show>
      <Show when={props.runsHref}>{(href) =>
        <A href={href()} class="agent-conversations-all">All of {props.agentName}'s runs<Icon name="arrow-right" size={14} aria-hidden="true" /></A>
      }</Show>
    </Show>
    <Show when={props.state.askable()}>{(askable) =>
      <section class="agent-conversations-section">
        <h3>{props.agentName} can ask</h3>
        <Show when={askable().agents.length} fallback={<p class="agent-conversations-note">There is no other agent that {props.agentName} can ask.</p>}>
          <p class="agent-conversations-note">Every agent you can use, here and on linked gateways. {props.agentName} doesn’t know about the others.</p>
          <ul class="agent-conversations-askable" role="list">
            <For each={askable().agents}>{(agent) => <li>
              <span class="agent-conversations-small" aria-hidden="true"><AgentAvatarFill agentId={agent.id} avatar={agent.avatar} /></span>
              <b>{agent.name}</b>
              <Show when={agent.gateway}><em>@{agent.gateway}</em></Show>
            </li>}</For>
          </ul>
          <details class="agent-conversations-instructions" open={props.state.list.instructionsOpen}
            onToggle={(event) => { props.state.list.instructionsOpen = event.currentTarget.open; }}>
            <summary><Icon name="chevron-right" size={14} aria-hidden="true" />What {props.agentName} sees in the instructions</summary>
            <pre>{askable().instructions}</pre>
          </details>
          <Show when={askable().hopLimit}>{(limit) => <p class="agent-conversations-hops">
            <span>{limit() === 1 ? "1 hop" : `${limit()} hops`} per pair of agents in a conversation.</span>
            <Show when={props.hopSettingsHref}>{(href) => <A href={href()}>Change in Settings</A>}</Show>
          </p>}</Show>
        </Show>
      </section>
    }</Show>
  </div>;
}
