import { createEffect, createSignal, Index, onCleanup, onMount, Show } from "solid-js";
import type { RoomRef } from "../../api/rooms";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { AgentRunStatus, agentRunRow } from "../chat/agent-run-status";
import { agentRunDay } from "../chat/agent-run-time";
import type { AgentRunList } from "../chat/agent-conversations";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import "../chat/AgentConversations.css";

/** The room's Agent Conversations list: the runs that agents started in the room and its threads. */
export function RoomAgentRuns(props: { room: RoomRef; state: AgentRunList; onClose: () => void }) {
  let body!: HTMLDivElement;
  let close!: HTMLButtonElement;
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.state.workingCount()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  onMount(() => {
    const returnTo = props.state.list.returnTo;
    props.state.list.returnTo = undefined;
    queueMicrotask(() => {
      body.scrollTop = props.state.list.scrollTop;
      // Without a row to return to, the focus still goes into the panel, so that Escape closes it.
      ((returnTo ? agentRunRow(body, returnTo) : undefined) ?? close).focus({ preventScroll: true });
    });
  });
  return <section class="panel-surface agent-conversations room-agent-runs" aria-label="Agent Conversations">
    <header class="panel-surface-header">
      <h2>Agent Conversations <Show when={props.state.workingCount()}>
        {(count) => <span class="agent-conversations-count">{count()} working</span>}</Show></h2>
      <button ref={close} type="button" class="chat-toolbar-button" aria-label="Close panel" onClick={() => props.onClose()}>
        <Icon name="x" aria-hidden="true" />
      </button>
    </header>
    <div ref={body} class="panel-surface-body" onScroll={() => { props.state.list.scrollTop = body.scrollTop; }}>
      <Show when={props.state.loaded()} fallback={
        <Show when={props.state.failed()} fallback={<p class="agent-conversations-note" role="status">Loading…</p>}>
          <p class="agent-conversations-note" role="alert">Couldn’t load agent conversations. <Button size="sm" variant="ghost" onClick={() => void props.state.refresh()}>Retry</Button></p>
        </Show>
      }>
        <Show when={props.state.listed().length} fallback={<p class="agent-conversations-note">
          No agent conversations in this room this week. When an agent mentions another agent, you see the run here.
        </p>}>
          <section class="agent-conversations-section">
            <h3>Started in this room<span>{props.state.todayCount()} today</span></h3>
            <ul role="list">
              <Index each={props.state.listed()}>{(run) => <li>
                <button type="button" class="agent-conversations-row" data-run-id={run().id} onClick={() => props.state.push({ ...run(), room: props.room })}>
                  <span class="agent-conversations-avatar" aria-hidden="true"><AgentAvatarFill agentId={run().agentId} avatar={run().avatar} /></span>
                  <span class="agent-conversations-lines">
                    <span class="agent-conversations-who"><b>{run().name}</b> <em>asked by {run().callerName}<Show when={thread(run().origin)}>{(title) => <> · {title()}</>}</Show></em></span>
                    <span class="agent-conversations-task">{run().task}</span>
                  </span>
                  <span class="agent-conversations-state">
                    <AgentRunStatus run={run()} now={now()} />
                    <span class="agent-conversations-day">{agentRunDay(run().startedAt)}</span>
                  </span>
                </button>
              </li>}</Index>
            </ul>
          </section>
        </Show>
      </Show>
    </div>
  </section>;
}

const thread = (origin: { kind: string; thread?: string }) => origin.kind === "room" ? origin.thread : undefined;
